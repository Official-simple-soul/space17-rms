-- A request is urgent or normal; "Can wait" is gone. Any that had it become normal.
update public.requests set priority = 'normal' where priority = 'low';
alter table public.requests drop constraint requests_priority_check;
alter table public.requests add constraint requests_priority_check check (priority in ('urgent', 'normal'));

CREATE OR REPLACE FUNCTION public.save_request(p_org uuid, p_id uuid, p_department uuid, p_category uuid, p_title text, p_purpose text, p_needed_by date, p_supplier text, p_items jsonb, p_lock integer, p_provision text DEFAULT NULL::text, p_budget_month date DEFAULT NULL::date, p_priority text DEFAULT NULL::text, p_priority_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v public.requests; v_id uuid := p_id; v_total numeric;
  v_month date; v_this date := app.this_month(p_org);
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_department is not null and not app.in_my_department(p_org, p_department) then
    raise exception 'department_unavailable' using errcode = '22023';
  end if;
  if p_category is not null and not exists (select 1 from public.categories
    where org_id = p_org and id = p_category and archived_at is null) then
    raise exception 'category_unavailable' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  if p_budget_month <> date_trunc('month', p_budget_month)::date then
    raise exception 'invalid_budget_month' using errcode = '22023';
  end if;

  if p_priority not in ('urgent', 'normal') then
    raise exception 'invalid_priority' using errcode = '22023';
  end if;

  if p_id is null then
    v_month := coalesce(p_budget_month, app.default_budget_month(p_org));
    if v_month not between v_this and (v_this + interval '2 months')::date then
      raise exception 'invalid_budget_month' using errcode = '22023';
    end if;
    insert into public.requests (org_id, requester_id, budget_month) values (p_org, v_me, v_month) returning id into v_id;
  else
    v := app.lock_own_request(p_id, p_lock);
    if v.org_id <> p_org or v.status not in ('draft', 'returned') then
      raise exception 'request_locked' using errcode = '22023';
    end if;
    v_month := coalesce(p_budget_month, v.budget_month);
    if v_month <> v.budget_month and v_month not between v_this and (v_this + interval '2 months')::date then
      raise exception 'invalid_budget_month' using errcode = '22023';
    end if;
    delete from public.request_items where request_id = p_id;
  end if;
  insert into public.request_items (org_id, request_id, position, description, quantity, unit_price_minor)
  select p_org, v_id, i.n, btrim(coalesce(i.description, '')), coalesce(i.quantity, 0), coalesce(i.unit_price_minor, 0)
  from rows from (jsonb_to_recordset(p_items) as (description text, quantity numeric, unit_price_minor bigint))
    with ordinality as i (description, quantity, unit_price_minor, n);
  select coalesce(sum(line_total_minor), 0) into v_total from public.request_items where request_id = v_id;
  if v_total > 900000000000000 then raise exception 'invalid_items' using errcode = '22023'; end if;
  update public.requests set category_id = p_category, department_id = p_department,
    title = btrim(coalesce(p_title, '')), purpose = btrim(coalesce(p_purpose, '')), needed_by = p_needed_by,
    preferred_supplier = left(btrim(coalesce(p_supplier, '')), 120), total_minor = v_total::bigint, approved_minor = null,
    provision = case when p_provision in ('money', 'provide') then p_provision end,
    budget_month = v_month,
    priority = coalesce(p_priority, priority),
    priority_reason = case when p_priority is null then priority_reason
      when p_priority = 'urgent' then left(btrim(coalesce(p_priority_reason, '')), 300) else '' end,
    lock_version = case when p_id is null then 1 else lock_version + 1 end
    where id = v_id returning * into v;
  return jsonb_build_object('id', v_id, 'version', v.lock_version);
end $function$;

CREATE OR REPLACE FUNCTION public.import_requests(p_org uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me uuid := app.membership_id(p_org); v_batch uuid := gen_random_uuid(); r jsonb; v_saved jsonb; d record;
  v_count integer;
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'invalid_import' using errcode = '22023';
  end if;
  perform set_config('app.quiet_notify', 'on', true);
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
end $function$;

CREATE OR REPLACE FUNCTION public.set_request_priority(p_id uuid, p_lock integer, p_priority text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_before jsonb; v_reason text := btrim(coalesce(p_reason, ''));
begin
  v := app.lock_request(p_id, p_lock);
  if not app.can_set_priority(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_priority is null or p_priority not in ('urgent', 'normal') then
    raise exception 'invalid_priority' using errcode = '22023';
  end if;
  if p_priority = v.priority then raise exception 'priority_unchanged' using errcode = '22023'; end if;
  if char_length(v_reason) not between 5 and 300 then raise exception 'reason_required' using errcode = '22023'; end if;
  v_before := jsonb_build_object('priority', v.priority, 'priority_reason', v.priority_reason);
  update public.requests set priority = p_priority,
    priority_reason = case when p_priority = 'urgent' then v_reason else '' end,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body)
    values (v.org_id, p_id, app.membership_id(v.org_id), 'priority_' || p_priority, v_reason);
  perform app.notify(v.org_id, array[v.requester_id], 'request_priority', p_id,
    app.request_payload(v) || jsonb_build_object('priority', p_priority));
  perform app.write_audit(v.org_id, 'request.priority_changed', 'request', p_id, v_before,
    jsonb_build_object('priority', v.priority, 'priority_reason', v.priority_reason), v_reason);
end $function$;
