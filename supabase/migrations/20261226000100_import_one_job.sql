-- Uploading a sheet as one job: every row becomes an item of a single request, named by the person.
-- Without a job, each row is still its own request, as before.

drop function public.import_requests(uuid, jsonb);

create function public.import_requests(p_org uuid, p_rows jsonb, p_job jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := app.membership_id(p_org); v_batch uuid := gen_random_uuid(); r jsonb; v_saved jsonb; d record;
  v_count integer; v_title text; v_purpose text; v_urgent jsonb;
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'invalid_import' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) is distinct from 'object' or coalesce(r ->> 'provision', '') not in ('money', 'provide')
      or coalesce(r ->> 'unit_price_minor', '') !~ '^[0-9]{1,12}$'
      or coalesce(r ->> 'quantity', '') !~ '^[0-9]{1,6}(\.[0-9]{1,3})?$'
      or (r ->> 'department') is null
      or coalesce(r ->> 'priority', 'normal') not in ('urgent', 'normal')
      or coalesce(r ->> 'needed_by', '') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
      or coalesce(r ->> 'budget_month', '') !~ '^([0-9]{4}-[0-9]{2}-01)?$' then
      raise exception 'invalid_import' using errcode = '22023';
    end if;
  end loop;

  if p_job is not null then
    v_title := btrim(coalesce(p_job ->> 'title', ''));
    v_purpose := btrim(coalesce(p_job ->> 'purpose', ''));
    if jsonb_typeof(p_job) is distinct from 'object' or char_length(v_title) not between 2 and 120
      or char_length(v_purpose) not between 2 and 2000 then
      raise exception 'invalid_job' using errcode = '22023';
    end if;
    if jsonb_array_length(p_rows) > 50 then raise exception 'job_too_big' using errcode = '22023'; end if;
    -- One request has one unit, one way of being provided and one budget month.
    if (select count(distinct (x ->> 'department', x ->> 'provision', coalesce(x ->> 'budget_month', '')))
        from jsonb_array_elements(p_rows) x) <> 1 then
      raise exception 'job_mixed' using errcode = '22023';
    end if;
    r := p_rows -> 0;
    -- Urgent if any item is, with that item's reason.
    select x into v_urgent from jsonb_array_elements(p_rows) with ordinality as e(x, n)
      where x ->> 'priority' = 'urgent' order by n limit 1;
    v_saved := public.save_request(p_org, null, (r ->> 'department')::uuid, null, v_title, v_purpose,
      (select min(nullif(x ->> 'needed_by', '')::date) from jsonb_array_elements(p_rows) x),
      -- A preferred supplier only if every item names the same one.
      (select case when count(distinct coalesce(x ->> 'supplier', '')) = 1 then left(min(coalesce(x ->> 'supplier', '')), 120) else '' end
        from jsonb_array_elements(p_rows) x),
      (select jsonb_agg(jsonb_build_object('description', left(x ->> 'title', 200),
          'quantity', (x ->> 'quantity')::numeric, 'unit_price_minor', (x ->> 'unit_price_minor')::bigint) order by n)
        from jsonb_array_elements(p_rows) with ordinality as e(x, n)),
      null, r ->> 'provision', nullif(r ->> 'budget_month', '')::date,
      case when v_urgent is null then 'normal' else 'urgent' end, v_urgent ->> 'priority_reason');
    update public.requests set import_batch = v_batch where id = (v_saved ->> 'id')::uuid;
    -- A single request is announced like one sent from the form.
    perform public.submit_request((v_saved ->> 'id')::uuid, (v_saved ->> 'version')::integer);
    perform app.write_audit(p_org, 'request.imported', 'request', (v_saved ->> 'id')::uuid, null,
      jsonb_build_object('batch', v_batch, 'rows', jsonb_array_length(p_rows), 'one_job', true));
    return jsonb_build_object('batch', v_batch, 'count', 1);
  end if;

  perform set_config('app.quiet_notify', 'on', true);
  for r in select value from jsonb_array_elements(p_rows) loop
    v_saved := public.save_request(p_org, null, (r ->> 'department')::uuid, nullif(r ->> 'category', '')::uuid,
      left(r ->> 'title', 120), left(r ->> 'purpose', 2000), nullif(r ->> 'needed_by', '')::date,
      left(coalesce(r ->> 'supplier', ''), 120),
      jsonb_build_array(jsonb_build_object('description', left(r ->> 'title', 200),
        'quantity', (r ->> 'quantity')::numeric, 'unit_price_minor', (r ->> 'unit_price_minor')::bigint)),
      null, r ->> 'provision', nullif(r ->> 'budget_month', '')::date,
      coalesce(r ->> 'priority', 'normal'), r ->> 'priority_reason');
    update public.requests set import_batch = v_batch where id = (v_saved ->> 'id')::uuid;
    perform public.submit_request((v_saved ->> 'id')::uuid, (v_saved ->> 'version')::integer);
  end loop;
  perform set_config('app.quiet_notify', 'off', true);
  for d in select department_id, count(*)::integer as n,
      count(*) filter (where priority = 'urgent')::integer as urgent from public.requests
    where org_id = p_org and requester_id = v_me and import_batch = v_batch group by department_id loop
    perform app.notify(p_org, array(select app.department_approvers(p_org, d.department_id, v_me)), 'requests_imported', null,
      jsonb_build_object('requester', app.member_name(v_me), 'count', d.n, 'urgent_count', d.urgent,
        'title', d.n || case when d.n = 1 then ' request' else ' requests' end));
  end loop;
  select count(*) into v_count from public.requests where requester_id = v_me and import_batch = v_batch;
  perform app.write_audit(p_org, 'request.imported', 'request', null, null,
    jsonb_build_object('batch', v_batch, 'rows', v_count));
  return jsonb_build_object('batch', v_batch, 'count', v_count);
end $$;

revoke execute on function public.import_requests(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.import_requests(uuid, jsonb, jsonb) to authenticated;
