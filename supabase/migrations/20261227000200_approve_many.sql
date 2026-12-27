-- Approving several requests at once. Each is approved in full at the step waiting on the caller,
-- exactly as if it were opened and approved; one that can't be (their own, or already decided) is skipped.

-- The request lists say which requests the caller can approve now.
drop function public.list_requests(uuid, text, text, text, uuid, uuid, text, boolean, integer, integer, text);

CREATE FUNCTION public.list_requests(p_org uuid, p_view text DEFAULT 'mine'::text, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_department uuid DEFAULT NULL::uuid, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_priority text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, number text, title text, requester text, category text, department text, status text, provision text, total_minor bigint, approved_minor bigint, submitted_at timestamp with time zone, waiting_since timestamp with time zone, updated_at timestamp with time zone, total bigint, priority text, budget_month date, can_approve boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v_all boolean; v_view uuid[]; v_pay boolean; v_steps uuid[]; v_involved uuid[];
begin
  v_all := app.has_perm(p_org, 'requests.view') or app.has_support_access(p_org);
  if v_me is null and not v_all then raise exception 'not_allowed' using errcode = '42501'; end if;
  -- Worked out once, instead of for every request.
  if p_view in ('inbox', 'all') then
    v_steps := array(select app.actionable_steps(p_org, v_me));
  end if;
  if p_view = 'all' and not v_all then
    v_view := app.perm_departments(p_org, array['requests.view']);
    v_pay := app.perm_org(p_org, array['payments.record', 'payments.void']);
    v_involved := array(select ru.request_id from public.approval_runs ru join public.approval_steps st on st.run_id = ru.id
      where ru.org_id = p_org and (st.id = any (v_steps)
        or exists (select 1 from public.approval_actions a where a.step_id = st.id and a.membership_id = v_me)));
  end if;
  return query
  with found as (
    select r.*, coalesce(c.name, '') as category_name, coalesce(d.name, '') as department_name, coalesce(nullif(btrim(pf.full_name), ''), 'Unnamed member') as who, st.activated_at, st.id as active_step
    from public.requests r
    left join public.categories c on c.id = r.category_id
    left join public.departments d on d.id = r.department_id
    left join public.memberships mm on mm.id = r.requester_id
    left join public.profiles pf on pf.user_id = mm.user_id
    left join public.approval_runs ru on ru.request_id = r.id and ru.status = 'active'
    left join public.approval_steps st on st.run_id = ru.id and st.status = 'active'
    where r.org_id = p_org
      and (p_status is null or r.status = p_status or (p_status = 'to_hand_over' and app.ready_to_hand_over(r)))
      and (p_category is null or r.category_id = p_category)
      and (p_department is null or r.department_id = p_department)
      and (p_priority is null or r.priority = p_priority)
      and case p_view
        when 'mine' then r.requester_id = v_me
        when 'inbox' then r.status = 'pending' and st.id = any (v_steps)
        when 'all' then r.status <> 'draft' and (v_all or r.requester_id = v_me or r.department_id = any (v_view)
          or (v_pay and (r.status in ('approved', 'needs_review', 'funds_released', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'bought', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded')
            or exists (select 1 from public.payments pm where pm.request_id = r.id)))
          or r.id = any (v_involved))
        else false end
  )
  select f.id, f.number, f.title, f.who, f.category_name, f.department_name, f.status, coalesce(f.provision, 'money'),
    f.total_minor, f.approved_minor,
    f.submitted_at, f.activated_at, f.updated_at, count(*) over (), f.priority,
    case when f.in_budget then f.budget_month end,
    coalesce(f.status = 'pending' and f.active_step = any (v_steps), false)
  from found f
  where app.matches(concat_ws(' ', f.number, f.title, f.who, f.category_name, f.department_name), p_search)
  order by
    case when p_sort = 'amount' and not p_desc then f.total_minor end asc,
    case when p_sort = 'amount' and p_desc then f.total_minor end desc,
    case when p_sort in ('title', 'requester', 'category', 'status') and not p_desc then lower(case p_sort
      when 'title' then f.title when 'requester' then f.who when 'category' then f.category_name else f.status end) end asc,
    case when p_sort in ('title', 'requester', 'category', 'status') and p_desc then lower(case p_sort
      when 'title' then f.title when 'requester' then f.who when 'category' then f.category_name else f.status end) end desc,
    case when p_sort = 'date' and not p_desc then coalesce(f.submitted_at, f.created_at) end asc,
    case when p_sort is null and p_view = 'inbox' then f.priority = 'urgent' end desc,
    case when p_sort is null and p_view = 'inbox' then f.activated_at end asc,
    coalesce(f.submitted_at, f.created_at) desc, f.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end $function$;

revoke execute on function public.list_requests(uuid, text, text, text, uuid, uuid, text, boolean, integer, integer, text) from public, anon;
grant execute on function public.list_requests(uuid, text, text, text, uuid, uuid, text, boolean, integer, integer, text) to authenticated;

create function public.approve_requests(p_org uuid, p_ids uuid[], p_comment text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org); v_id uuid; v_step uuid; v_lock integer;
  v_approved integer := 0; v_skipped integer := 0;
begin
  if v_me is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_ids is null or cardinality(p_ids) not between 1 and 100 then
    raise exception 'invalid_ids' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_comment, ''))) > 1000 then raise exception 'invalid_comment' using errcode = '22023'; end if;
  foreach v_id in array (select array_agg(distinct x) from unnest(p_ids) x) loop
    select st.id, r.lock_version into v_step, v_lock
      from public.requests r
      join public.approval_runs ru on ru.request_id = r.id and ru.status = 'active'
      join public.approval_steps st on st.run_id = ru.id and st.status = 'active'
      where r.id = v_id and r.org_id = p_org and r.status = 'pending'
        and st.id in (select app.actionable_steps(p_org, v_me))
      limit 1;
    if v_step is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    begin
      perform public.decide_request(v_step, v_lock, 'approve', p_comment);
      v_approved := v_approved + 1;
    exception when others then
      v_skipped := v_skipped + 1;
    end;
  end loop;
  return jsonb_build_object('approved', v_approved, 'skipped', v_skipped);
end $$;

revoke execute on function public.approve_requests(uuid, uuid[], text) from public, anon;
grant execute on function public.approve_requests(uuid, uuid[], text) to authenticated;
