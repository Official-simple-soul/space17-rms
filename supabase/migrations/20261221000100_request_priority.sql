-- How urgent a request is: urgent, normal or low ("Can wait"). Urgent needs a reason, comes first for
-- approvers and in payments due, and never skips an approval. It is internal: it is not in the budget
-- sent to the funder, nor in the monthly report.

alter table public.requests
  add column priority text not null default 'normal' check (priority in ('urgent', 'normal', 'low')),
  add column priority_reason text not null default '' check (char_length(priority_reason) <= 300);

alter table public.request_events drop constraint request_events_type_check;
alter table public.request_events add constraint request_events_type_check check (type in (
  'submitted', 'approved', 'returned', 'rejected', 'withdrawn', 'reassigned', 'commented', 'paid', 'payment_voided',
  'payment_confirmed', 'handed_over', 'item_received', 'reminded', 'edited', 'reopened', 'refund_requested',
  'refund_approved', 'refund_declined', 'refund_made', 'refund_confirmed',
  'priority_urgent', 'priority_normal', 'priority_low'));

-- Saving: leaving the priority out keeps what it was.
drop function public.save_request(uuid, uuid, uuid, uuid, text, text, date, text, jsonb, integer, text, date);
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

  if p_priority not in ('urgent', 'normal', 'low') then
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
revoke execute on function public.save_request(uuid, uuid, uuid, uuid, text, text, date, text, jsonb, integer, text, date, text, text) from public, anon;
grant execute on function public.save_request(uuid, uuid, uuid, uuid, text, text, date, text, jsonb, integer, text, date, text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.submit_request(p_id uuid, p_lock integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_me uuid; v_run uuid; v_step uuid;
begin
  v := app.lock_own_request(p_id, p_lock);
  v_me := v.requester_id;
  if not app.has_perm(v.org_id, 'requests.create', null, v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.status not in ('draft', 'returned') then raise exception 'request_locked' using errcode = '22023'; end if;
  perform app.lock_org(v.org_id);
  if v.department_id is null then raise exception 'department_missing' using errcode = '22023'; end if;
  if not app.in_my_department(v.org_id, v.department_id) then
    raise exception 'department_unavailable' using errcode = '22023';
  end if;
  if v.category_id is not null and not exists (select 1 from public.categories
    where id = v.category_id and archived_at is null) then
    raise exception 'category_unavailable' using errcode = '22023';
  end if;
  if char_length(v.title) < 2 or char_length(v.purpose) < 2 then
    raise exception 'request_incomplete' using errcode = '22023';
  end if;
  if exists (select 1 from public.request_items i where i.request_id = p_id
    and (char_length(i.description) < 2 or i.quantity <= 0 or i.unit_price_minor < 0
      -- A price is optional when the item is provided.
      or (i.unit_price_minor = 0 and v.provision is distinct from 'provide'))) then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  if v.priority = 'urgent' and char_length(v.priority_reason) < 5 then
    raise exception 'urgent_reason_missing' using errcode = '22023';
  end if;
  if v.provision is null then raise exception 'provision_missing' using errcode = '22023'; end if;
  -- A provided item needs no amount; an estimate helps the approver.
  if v.total_minor <= 0 and v.provision = 'money' then raise exception 'amount_missing' using errcode = '22023'; end if;
  -- Fail now rather than leave a request nobody can decide.
  if not exists (select 1 from app.department_approvers(v.org_id, v.department_id, v_me)) then
    raise exception 'no_approver' using errcode = '22023';
  end if;

  update public.requests set status = 'pending', number = coalesce(number, app.next_number(org_id, 'request')),
    submitted_at = now(), decided_at = null, approved_minor = null, lock_version = lock_version + 1
    where id = p_id returning * into v;
  update public.request_items set approved_minor = null where request_id = p_id;
  insert into public.approval_runs (org_id, request_id, run_no, snapshot)
  select v.org_id, p_id, (select count(*) + 1 from public.approval_runs where request_id = p_id),
    jsonb_build_object('title', v.title, 'purpose', v.purpose, 'department_id', v.department_id, 'provision', v.provision,
      'priority', v.priority, 'priority_reason', v.priority_reason,
      'category_id', v.category_id, 'needed_by', v.needed_by, 'supplier', v.preferred_supplier, 'total_minor', v.total_minor,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity,
        'unit_price_minor', i.unit_price_minor, 'line_total_minor', i.line_total_minor) order by i.position), '[]'::jsonb)
        from public.request_items i where i.request_id = p_id),
      'attachments', (select coalesce(jsonb_agg(a.id order by a.created_at), '[]'::jsonb) from public.attachments a
        where a.request_id = p_id and a.ready_at is not null and a.removed_at is null))
  returning id into v_run;
  insert into public.approval_steps (org_id, run_id, position, name, approver_type, required_approvals)
    values (v.org_id, v_run, 1, 'Approval', 'department', 1) returning id into v_step;
  insert into public.request_events (org_id, request_id, actor_id, type, amount_minor)
    values (v.org_id, p_id, v_me, 'submitted', v.total_minor);
  perform app.activate_step(v_step, v);
  perform app.write_audit(v.org_id, 'request.submitted', 'request', p_id, null,
    jsonb_build_object('number', v.number, 'total_minor', v.total_minor));
  return jsonb_build_object('id', p_id, 'version', v.lock_version);
end $function$;

-- Notices about an urgent request say so.
CREATE OR REPLACE FUNCTION app.request_payload(p requests)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('number', p.number, 'title', p.title, 'requester', app.member_name(p.requester_id),
    'actor', app.member_name(app.membership_id(p.org_id)))
    || case when p.priority = 'urgent' then jsonb_build_object('urgent', true) else '{}'::jsonb end
$function$;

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
      or coalesce(r ->> 'priority', 'normal') not in ('urgent', 'normal', 'low')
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

-- Whoever can approve a request can change its priority until it is fully paid or decided against.
create function app.can_set_priority(p public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.status in ('pending', 'approved', 'part_paid') and app.membership_id(p.org_id) is distinct from p.requester_id
    and (app.is_request_approver(p) or exists (
      select 1 from public.approval_runs ru join public.approval_steps st on st.run_id = ru.id
      where ru.request_id = p.id and ru.status = 'active' and st.status = 'active'
        and app.can_act(st.id, app.membership_id(p.org_id))))
$$;
revoke execute on function app.can_set_priority(public.requests) from public, anon;

create function public.set_request_priority(p_id uuid, p_lock integer, p_priority text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_before jsonb; v_reason text := btrim(coalesce(p_reason, ''));
begin
  v := app.lock_request(p_id, p_lock);
  if not app.can_set_priority(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_priority is null or p_priority not in ('urgent', 'normal', 'low') then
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
end $$;
revoke execute on function public.set_request_priority(uuid, integer, text, text) from public, anon;
grant execute on function public.set_request_priority(uuid, integer, text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.get_request(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_me uuid; t public.threads; v_base jsonb;
begin
  v := app.get_visible_request(p_id);
  v_me := app.membership_id(v.org_id);
  select * into t from public.threads where request_id = p_id and kind = 'request';
  v_base := app.request_detail(p_id);
  return v_base || jsonb_build_object(
    'chat', jsonb_build_object(
      'status', coalesce(t.status, 'answered'),
      'messages', case when t.id is null then '[]'::jsonb else app.thread_json(t.id, v.department_id, v.requester_id) end),
    'can_message', v_me is not null and v.status <> 'draft',
    'can_ask', v_me is not null and v_me <> v.requester_id and v.status not in ('draft', 'cancelled', 'rejected', 'closed'),
    'reminder', app.reminder_state(v),
    'refund', case when v.refund_minor is not null then jsonb_build_object('amount_minor', v.refund_minor,
      'paid_on', v.refund_paid_on, 'reference', v.refund_reference) end,
    'can_change', v_me = v.requester_id and v.status = 'pending',
    'can_reopen', app.is_request_approver(v) and v.provision = 'money' and v.status in ('part_paid', 'paid'),
    'can_refund', v_me = v.requester_id and app.can_refund(v),
    'can_decide_refund', app.is_request_approver(v) and v.status = 'refund_requested',
    'can_mark_refund', v_me = v.requester_id and v.status = 'refund_approved',
    'can_confirm_refund', v.status = 'refund_made' and v_me is distinct from v.requester_id
      and (app.is_request_approver(v) or app.has_perm(v.org_id, 'payments.record')),
    'priority', v.priority, 'priority_reason', v.priority_reason, 'can_set_priority', app.can_set_priority(v),
    'budget_month', v.budget_month,
    'added_after_budget', v.status <> 'draft' and app.added_after_budget(v));
end $function$;

-- Lists show the priority; approvals and payments due put urgent ones first.
drop function public.list_requests(uuid, text, text, text, uuid, uuid, text, boolean, integer, integer);
CREATE OR REPLACE FUNCTION public.list_requests(p_org uuid, p_view text DEFAULT 'mine'::text, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_department uuid DEFAULT NULL::uuid, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_priority text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, number text, title text, requester text, category text, department text, status text, provision text, total_minor bigint, approved_minor bigint, submitted_at timestamp with time zone, waiting_since timestamp with time zone, updated_at timestamp with time zone, total bigint, priority text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v_all boolean; v_view uuid[]; v_pay boolean; v_steps uuid[]; v_involved uuid[];
begin
  v_all := app.has_perm(p_org, 'requests.view') or app.has_support_access(p_org);
  if v_me is null and not v_all then raise exception 'not_allowed' using errcode = '42501'; end if;
  -- Worked out once, instead of for every request.
  if p_view = 'inbox' or (p_view = 'all' and not v_all) then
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
    select r.*, coalesce(c.name, '') as category_name, coalesce(d.name, '') as department_name, coalesce(nullif(btrim(pf.full_name), ''), 'Unnamed member') as who, st.activated_at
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
          or (v_pay and (r.status in ('approved', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'bought', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded')
            or exists (select 1 from public.payments pm where pm.request_id = r.id)))
          or r.id = any (v_involved))
        else false end
  )
  select f.id, f.number, f.title, f.who, f.category_name, f.department_name, f.status, coalesce(f.provision, 'money'),
    f.total_minor, f.approved_minor,
    f.submitted_at, f.activated_at, f.updated_at, count(*) over (), f.priority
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

drop function public.list_payable(uuid, text, uuid, text, boolean, integer, integer);
CREATE OR REPLACE FUNCTION public.list_payable(p_org uuid, p_search text DEFAULT ''::text, p_department uuid DEFAULT NULL::uuid, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, number text, title text, requester text, department text, approved_minor bigint, paid_minor bigint, needed_by date, decided_at timestamp with time zone, is_own boolean, total bigint, priority text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform app.require_payments(p_org);
  return query
  with due as (
    select r.*, app.member_name(r.requester_id) as who, coalesce(d.name, '') as department_name, app.paid_minor(r.id) as paid
    from public.requests r left join public.departments d on d.id = r.department_id
    where r.org_id = p_org and r.status in ('approved', 'part_paid') and r.provision = 'money'
      and (p_department is null or r.department_id = p_department)
  )
  select f.id, f.number, f.title, f.who, f.department_name, f.approved_minor, f.paid, f.needed_by, f.decided_at,
    coalesce(f.requester_id = app.membership_id(p_org), false), count(*) over (), f.priority
  from due f
  where app.matches(concat_ws(' ', f.number, f.title, f.who, f.department_name), p_search)
  order by
    case when p_sort = 'balance' and not p_desc then f.approved_minor - f.paid end asc,
    case when p_sort = 'balance' and p_desc then f.approved_minor - f.paid end desc,
    case when p_sort in ('title', 'requester') and not p_desc then lower(case p_sort when 'title' then f.title else f.who end) end asc,
    case when p_sort in ('title', 'requester') and p_desc then lower(case p_sort when 'title' then f.title else f.who end) end desc,
    case when p_sort = 'needed' and not p_desc then f.needed_by end asc nulls last,
    case when p_sort = 'needed' and p_desc then f.needed_by end desc nulls last,
    case when p_sort = 'approved' and p_desc then f.decided_at end desc,
    case when p_sort is null then f.priority = 'urgent' end desc,
    f.decided_at, f.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $function$;
revoke execute on function public.list_payable(uuid, text, uuid, text, boolean, integer, integer) from public, anon;
grant execute on function public.list_payable(uuid, text, uuid, text, boolean, integer, integer) to authenticated;
