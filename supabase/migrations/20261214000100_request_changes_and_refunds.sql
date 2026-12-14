-- Changing a request after it was sent, giving money back when the agreed cost no longer holds,
-- and sending many requests at once from a spreadsheet.
--
-- Pending: the requester explains in the conversation why, and the request comes back to them to edit and send again.
-- Paid but not confirmed: if the approver agrees to a change, they reopen it and approval starts again, with what was
-- already paid counting towards the new amount. If not, the requester asks for a refund, the approver approves it,
-- the requester sends the money back and says so, and the approver (or Finance) confirms it arrived.

alter table public.requests drop constraint requests_status_check;
alter table public.requests add constraint requests_status_check check (status in ('draft', 'pending', 'returned',
  'rejected', 'approved', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'cancelled', 'handed_over',
  'refund_requested', 'refund_approved', 'refund_made', 'refunded'));

alter table public.request_events drop constraint request_events_type_check;
alter table public.request_events add constraint request_events_type_check check (type in ('submitted', 'approved',
  'returned', 'rejected', 'withdrawn', 'reassigned', 'commented', 'paid', 'payment_voided', 'payment_confirmed',
  'handed_over', 'item_received', 'reminded', 'edited', 'reopened', 'refund_requested', 'refund_approved',
  'refund_declined', 'refund_made', 'refund_confirmed'));

alter table public.requests
  add column refund_minor bigint check (refund_minor > 0),
  -- Where a declined refund goes back to.
  add column refund_from text check (refund_from in ('part_paid', 'paid', 'returned', 'rejected')),
  add column refund_paid_on date,
  add column refund_reference text check (char_length(refund_reference) <= 200),
  add column import_batch uuid;
create index requests_import_idx on public.requests (requester_id, import_batch) where import_batch is not null;

-- Whoever may approve requests for the request's department, other than the requester.
create function app.is_request_approver(p public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.membership_id(p.org_id) in (select app.department_approvers(p.org_id, p.department_id, p.requester_id)), false)
$$;

-- Money was given and has not been confirmed as spent, so it can still be given back.
create function app.can_refund(p public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.provision = 'money' and p.status in ('pending', 'part_paid', 'paid', 'returned', 'rejected')
    and app.paid_minor(p.id) > 0
$$;

-- Ends the active approval, if any.
create function app.cancel_approval(p_request uuid) returns void
language sql security definer set search_path = '' as $$
  update public.approval_steps st set status = 'cancelled' from public.approval_runs ru
    where ru.request_id = p_request and ru.status = 'active' and st.run_id = ru.id and st.status in ('active', 'waiting');
  update public.approval_runs set status = 'cancelled' where request_id = p_request and status = 'active';
$$;

-- Adds a message to the request's conversation from the caller.
create function app.post_request_message(p public.requests, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.threads; v_me uuid := app.membership_id(p.org_id);
begin
  t := app.request_thread(p);
  insert into public.messages (org_id, thread_id, author_id, body) values (p.org_id, t.id, v_me, p_body);
  if v_me = p.requester_id then update public.threads set status = 'answered' where id = t.id; end if;
end $$;

-- Locks a request someone other than the requester is acting on.
create function app.lock_request(p_id uuid, p_lock integer) returns public.requests
language plpgsql security definer set search_path = '' as $$
declare v public.requests;
begin
  select * into v from public.requests where id = p_id for update;
  if v.id is null or not app.can_view_request(v) or app.membership_id(v.org_id) is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v.lock_version is distinct from p_lock then raise exception 'stale_request' using errcode = '22023'; end if;
  return v;
end $$;

create function app.request_payers(p_request uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select array(select distinct recorded_by from public.payments where request_id = p_request and status = 'recorded')
$$;

-- Existing functions, changed where marked.

CREATE OR REPLACE FUNCTION app.notify(p_org uuid, p_members uuid[], p_type text, p_request uuid, p_payload jsonb)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.notifications (org_id, membership_id, type, request_id, payload)
  select p_org, m.id, p_type, p_request, p_payload
  from public.memberships m
  where m.org_id = p_org and m.status = 'active' and m.id = any (p_members)
    and m.id is distinct from app.membership_id(p_org)
    -- A bulk upload sends one summary instead of a notice per request.
    and coalesce(current_setting('app.quiet_notify', true), '') <> 'on'
$function$;

CREATE OR REPLACE FUNCTION app.can_view_request(p requests)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p.org_id);
begin
  if v_me = p.requester_id then return true; end if;
  if p.status = 'draft' then return false; end if;
  if app.has_support_access(p.org_id) then return true; end if;
  if v_me is null then return false; end if;
  return app.has_perm(p.org_id, 'requests.view', p.department_id)
    or ((p.status in ('approved', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded')
        or exists (select 1 from public.payments pm where pm.request_id = p.id))
      and (app.has_perm(p.org_id, 'payments.record') or app.has_perm(p.org_id, 'payments.void')))
    or exists (
      select 1 from public.approval_runs ru join public.approval_steps st on st.run_id = ru.id
      where ru.request_id = p.id and (
        exists (select 1 from public.approval_actions a where a.step_id = st.id and a.membership_id = v_me)
        or (st.status = 'active' and app.can_act(st.id, v_me))));
end $function$;

CREATE OR REPLACE FUNCTION public.list_requests(p_org uuid, p_view text DEFAULT 'mine'::text, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_department uuid DEFAULT NULL::uuid, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, number text, title text, requester text, category text, department text, status text, provision text, total_minor bigint, approved_minor bigint, submitted_at timestamp with time zone, waiting_since timestamp with time zone, updated_at timestamp with time zone, total bigint)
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
    f.submitted_at, f.activated_at, f.updated_at, count(*) over ()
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
    case when p_sort is null and p_view = 'inbox' then f.activated_at end asc,
    coalesce(f.submitted_at, f.created_at) desc, f.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end $function$;

CREATE OR REPLACE FUNCTION public.my_work(p_org uuid)
 RETURNS TABLE(approvals bigint, unread bigint, open_requests bigint, returned bigint, to_confirm bigint, to_pay bigint, join_requests bigint, expenses_waiting bigint, expenses_returned bigint, reports_due bigint, questions bigint, reports_to_review bigint, to_hand_over bigint, to_collect bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org);
begin
  if v_me is null then
    return query select 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint,
      0::bigint, 0::bigint, 0::bigint, 0::bigint;
    return;
  end if;
  return query select
    case when exists (select 1 from app.permission_holders(p_org, 'requests.approve') h where h = v_me) then (
      select count(*) from app.actionable_steps(p_org, v_me))
    else 0 end,
    (select count(*) from public.notifications n where n.membership_id = v_me and n.read_at is null),
    (select count(*) from public.requests r where r.org_id = p_org and r.requester_id = v_me
      and r.status in ('pending', 'approved', 'part_paid', 'paid', 'received', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made')),
    (select count(*) from public.requests r where r.org_id = p_org and r.requester_id = v_me and r.status = 'returned'),
    (select count(*) from public.payments p join public.requests r on r.id = p.request_id
      where r.org_id = p_org and r.requester_id = v_me and p.status = 'recorded'
        and r.status in ('part_paid', 'paid', 'received')
        and not exists (select 1 from public.payment_confirmations c where c.payment_id = p.id))
    + (select count(*) from public.payments p where p.org_id = p_org and p.expense_line_id is not null
      and p.payee_membership_id = v_me and p.status = 'recorded'
      and not exists (select 1 from public.payment_confirmations c where c.payment_id = p.id)),
    case when app.has_perm(p_org, 'payments.record') then (select count(*) from public.requests r
      where r.org_id = p_org and r.status in ('approved', 'part_paid') and r.provision = 'money' and r.requester_id <> v_me)
      + (select count(*) from public.expense_lines e where e.org_id = p_org and app.owes_repayment(e)
        and v_me not in (e.paid_by_membership_id, e.entered_by)) else 0 end,
    case when app.has_perm(p_org, 'members.manage') then (select count(*) from public.join_requests j
      where j.org_id = p_org and j.status = 'pending' and j.created_at > now() - interval '14 days') else 0 end,
    (select count(*) from public.expense_lines e where e.org_id = p_org and e.status = 'submitted'
      and (app.perm_org(p_org, array['expenses.accept']) or e.department_id = any (app.perm_departments(p_org, array['expenses.accept'])))),
    (select count(*) from public.expense_lines e where e.org_id = p_org and e.entered_by = v_me and e.status = 'returned'),
    -- Only months that have ended: the current one is not due yet.
    (select count(*) from public.my_report_months(p_org) m where coalesce(m.status, 'draft') in ('draft', 'returned')
      and m.month < date_trunc('month', app.today(p_org))::date),
    -- Questions waiting for this person: about their requests, or about lines in their department's reports.
    (select count(*) from public.threads t join public.requests r on r.id = t.request_id
      where t.org_id = p_org and t.kind = 'request' and t.status = 'open' and r.requester_id = v_me)
    + (select count(*) from public.threads t join public.reports r on r.id = t.report_id
      where t.org_id = p_org and t.kind = 'line' and t.status = 'open' and r.status = 'under_review'
        and app.has_perm(p_org, 'reports.submit', r.department_id)),
    case when app.has_perm(p_org, 'reports.review') then (select count(*) from public.reports r
      where r.org_id = p_org and r.status = 'under_review' and r.submitted_by <> v_me) else 0 end,
    (select count(*) from public.requests r where r.org_id = p_org and app.ready_to_hand_over(r) and app.can_hand_over(r)),
    (select count(*) from public.requests r where r.org_id = p_org and r.requester_id = v_me and r.status = 'handed_over');
end $function$;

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

CREATE OR REPLACE FUNCTION public.decide_request(p_step uuid, p_lock integer, p_action text, p_comment text, p_items jsonb DEFAULT '[]'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v public.requests; st public.approval_steps; ru public.approval_runs; v_me uuid; v_next uuid;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), ''); v_total bigint; v_reduced boolean := false;
begin
  select r.* into v from public.requests r
    join public.approval_runs x on x.request_id = r.id join public.approval_steps s on s.run_id = x.id
    where s.id = p_step for update of r;
  if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(v.org_id);
  if v_me = v.requester_id then raise exception 'own_request' using errcode = '42501'; end if;
  if v.lock_version is distinct from p_lock then raise exception 'stale_request' using errcode = '22023'; end if;
  select * into st from public.approval_steps where id = p_step;
  select * into ru from public.approval_runs where id = st.run_id;
  if v.status <> 'pending' or ru.status <> 'active' or st.status <> 'active' then
    raise exception 'stale_request' using errcode = '22023';
  end if;
  if not app.can_act(p_step, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_action is null or p_action not in ('approve', 'return', 'reject') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if p_action <> 'approve' and char_length(coalesce(v_comment, '')) < 5 then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  if p_action = 'approve' and jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 0 then
    if exists (
      select 1 from jsonb_to_recordset(p_items) as x (id uuid, approved_minor bigint)
      left join public.request_items i on i.id = x.id and i.request_id = v.id
      where i.id is null or x.approved_minor is null or x.approved_minor < 0
        or x.approved_minor > coalesce(i.approved_minor, i.line_total_minor)
    ) or (select count(*) <> count(distinct x.id) from jsonb_to_recordset(p_items) as x (id uuid)) then
      raise exception 'invalid_amounts' using errcode = '22023';
    end if;
    update public.request_items i set approved_minor = x.approved_minor
      from jsonb_to_recordset(p_items) as x (id uuid, approved_minor bigint)
      where i.id = x.id and x.approved_minor < coalesce(i.approved_minor, i.line_total_minor);
    v_reduced := found;
  end if;
  select coalesce(sum(coalesce(approved_minor, line_total_minor)), 0) into v_total
    from public.request_items where request_id = v.id;
  if v_reduced and char_length(coalesce(v_comment, '')) < 5 then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  if v.total_minor > 0 and v_total = 0 then raise exception 'invalid_amounts' using errcode = '22023'; end if;

  insert into public.approval_actions (org_id, step_id, membership_id, action, comment, approved_minor)
    values (v.org_id, p_step, v_me, p_action, v_comment, case when p_action = 'approve' then v_total end);
  insert into public.request_events (org_id, request_id, actor_id, type, step_name, body, amount_minor)
    values (v.org_id, v.id, v_me, case p_action when 'approve' then 'approved' when 'return' then 'returned' else 'rejected' end,
      st.name, v_comment, case when v_reduced then v_total end);
  update public.requests set lock_version = lock_version + 1,
    approved_minor = case when p_action = 'approve' then v_total else approved_minor end
    where id = v.id returning * into v;

  if p_action = 'approve' then
    if (select count(*) from public.approval_actions where step_id = p_step and action = 'approve') >= st.required_approvals then
      update public.approval_steps set status = 'approved', decided_at = now() where id = p_step;
      select id into v_next from public.approval_steps
        where run_id = ru.id and status = 'waiting' order by position limit 1;
      if v_next is not null then
        perform app.activate_step(v_next, v);
      else
        update public.approval_runs set status = 'approved' where id = ru.id;
        -- Money with nothing to pay is done; items still have to be handed over.
        update public.requests set decided_at = now(),
          status = case when total_minor = 0 and provision = 'money' then 'closed' else 'approved' end,
          closed_at = case when total_minor = 0 and provision = 'money' then now() end where id = v.id;
        -- Changed after money was given: what was paid counts towards the new amount.
        if v.provision = 'money' and app.paid_minor(v.id) > 0 then v := app.refresh_payment_status(v.id); end if;
        perform app.notify(v.org_id, array[v.requester_id], 'request_approved', v.id, app.request_payload(v));
      end if;
    end if;
  else
    update public.approval_steps set status = case when id = p_step
        then case p_action when 'return' then 'returned' else 'rejected' end else 'cancelled' end,
      decided_at = case when id = p_step then now() end
      where run_id = ru.id and status in ('active', 'waiting');
    update public.approval_runs set status = case p_action when 'return' then 'returned' else 'rejected' end where id = ru.id;
    update public.requests set status = case p_action when 'return' then 'returned' else 'rejected' end,
      decided_at = now(), closed_at = case when p_action = 'reject' then now() end, approved_minor = null where id = v.id;
    perform app.notify(v.org_id, array[v.requester_id],
      case p_action when 'return' then 'request_returned' else 'request_rejected' end, v.id, app.request_payload(v));
  end if;
  perform app.write_audit(v.org_id, 'request.' || case p_action when 'approve' then 'approved' when 'return' then 'returned' else 'rejected' end,
    'request', v.id, null, jsonb_build_object('number', v.number, 'step', st.name,
      'approved_minor', case when p_action = 'approve' then v_total end), v_comment);
end $function$;

CREATE OR REPLACE FUNCTION public.withdraw_request(p_id uuid, p_lock integer, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests;
begin
  v := app.lock_own_request(p_id, p_lock);
  if v.status not in ('pending', 'returned') then raise exception 'request_locked' using errcode = '22023'; end if;
  if app.paid_minor(p_id) > 0 then raise exception 'refund_first' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.requests set status = 'cancelled', closed_at = now(), lock_version = lock_version + 1 where id = p_id;
  update public.approval_steps st set status = 'cancelled' from public.approval_runs ru
    where ru.request_id = p_id and ru.status = 'active' and st.run_id = ru.id and st.status in ('active', 'waiting');
  update public.approval_runs set status = 'cancelled' where request_id = p_id and status = 'active';
  insert into public.request_events (org_id, request_id, actor_id, type, body)
    values (v.org_id, p_id, v.requester_id, 'withdrawn', btrim(p_reason));
  perform app.write_audit(v.org_id, 'request.withdrawn', 'request', p_id, null, jsonb_build_object('number', v.number), btrim(p_reason));
end $function$;

CREATE OR REPLACE FUNCTION public.confirm_payment(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; pay public.payments;
begin
  select r.* into v from public.requests r join public.payments p on p.request_id = r.id where p.id = p_id for update of r;
  if v.id is null or v.requester_id is distinct from app.membership_id(v.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select * into pay from public.payments where id = p_id and status = 'recorded';
  if pay.id is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  insert into public.payment_confirmations (payment_id, org_id, confirmed_by)
    values (p_id, v.org_id, v.requester_id) on conflict do nothing;
  if not found then return; end if;
  insert into public.request_events (org_id, request_id, actor_id, type, step_name, amount_minor)
    values (v.org_id, v.id, v.requester_id, 'payment_confirmed', pay.number, pay.amount_minor);
  -- While the request is being changed or refunded, its status stays as it is.
  if v.status in ('approved', 'part_paid', 'paid', 'received') then v := app.refresh_payment_status(v.id); end if;
  perform app.notify(v.org_id, array[pay.recorded_by], 'payment_confirmed', v.id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'payment.confirmed', 'payment', p_id, null, jsonb_build_object('number', pay.number));
end $function$;

CREATE OR REPLACE FUNCTION app.queue_email()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.type in ('approval_needed', 'request_approved', 'request_returned', 'request_rejected', 'payment_recorded',
    'payment_voided', 'bank_details_changed', 'join_request', 'expense_returned', 'expense_rejected', 'report_submitted',
    'report_due_soon', 'report_due_today', 'report_late', 'request_question', 'report_approved', 'report_returned',
    'line_question', 'item_handed_over', 'repayment_recorded', 'request_reminder',
    'request_changing', 'request_reopened', 'refund_requested', 'refund_approved', 'refund_declined', 'refund_made',
    'refund_confirmed', 'requests_imported') then
    insert into public.email_outbox (notification_id) values (new.id);
  end if;
  return new;
end $function$;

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
      and (app.is_request_approver(v) or app.has_perm(v.org_id, 'payments.record')));
end $function$;

-- The requester takes back a request that is waiting for approval to change it. Why goes in the conversation.
create function public.change_request(p_id uuid, p_lock integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_reason text := btrim(coalesce(p_reason, ''));
begin
  v := app.lock_own_request(p_id, p_lock);
  if v.status <> 'pending' then raise exception 'request_locked' using errcode = '22023'; end if;
  if char_length(v_reason) not between 5 and 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  perform app.cancel_approval(p_id);
  update public.requests set status = 'returned', decided_at = null, approved_minor = null,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  perform app.post_request_message(v, v_reason);
  insert into public.request_events (org_id, request_id, actor_id, type, body)
    values (v.org_id, p_id, v.requester_id, 'edited', v_reason);
  perform app.notify(v.org_id, array(select app.department_approvers(v.org_id, v.department_id, v.requester_id)),
    'request_changing', p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.changing', 'request', p_id, null, jsonb_build_object('number', v.number), v_reason);
end $$;

-- An approver agrees to a change after money was given: the requester edits it and approval starts again.
create function public.reopen_request(p_id uuid, p_lock integer, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_note text := btrim(coalesce(p_note, ''));
begin
  v := app.lock_request(p_id, p_lock);
  if not app.is_request_approver(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v.provision is distinct from 'money' or v.status not in ('part_paid', 'paid') then
    raise exception 'request_locked' using errcode = '22023';
  end if;
  if char_length(v_note) not between 5 and 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.requests set status = 'returned', decided_at = null, lock_version = lock_version + 1
    where id = p_id returning * into v;
  perform app.post_request_message(v, v_note);
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, app.membership_id(v.org_id), 'reopened', v_note, app.paid_minor(p_id));
  perform app.notify(v.org_id, array[v.requester_id], 'request_reopened', p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.reopened', 'request', p_id, null, jsonb_build_object('number', v.number), v_note);
end $$;

-- The requester offers to give back everything paid on the request.
create function public.request_refund(p_id uuid, p_lock integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_reason text := btrim(coalesce(p_reason, '')); v_paid bigint;
begin
  v := app.lock_own_request(p_id, p_lock);
  if not app.can_refund(v) then raise exception 'request_locked' using errcode = '22023'; end if;
  if char_length(v_reason) not between 5 and 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  if not exists (select 1 from app.department_approvers(v.org_id, v.department_id, v.requester_id)) then
    raise exception 'no_approver' using errcode = '22023';
  end if;
  v_paid := app.paid_minor(p_id);
  perform app.cancel_approval(p_id);
  update public.requests set status = 'refund_requested', refund_minor = v_paid,
    refund_from = case when v.status = 'pending' then 'returned' else v.status end,
    refund_paid_on = null, refund_reference = null, closed_at = null, lock_version = lock_version + 1
    where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, v.requester_id, 'refund_requested', v_reason, v_paid);
  perform app.notify(v.org_id, array(select app.department_approvers(v.org_id, v.department_id, v.requester_id)),
    'refund_requested', p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.refund_requested', 'request', p_id, null,
    jsonb_build_object('number', v.number, 'amount_minor', v_paid), v_reason);
end $$;

create function public.decide_refund(p_id uuid, p_lock integer, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v := app.lock_request(p_id, p_lock);
  if not app.is_request_approver(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v.status <> 'refund_requested' or p_approve is null then raise exception 'stale_request' using errcode = '22023'; end if;
  if char_length(coalesce(v_note, '')) > 1000 or (not p_approve and char_length(coalesce(v_note, '')) < 5) then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  update public.requests set status = case when p_approve then 'refund_approved' else refund_from end,
    closed_at = case when not p_approve and refund_from = 'rejected' then now() end,
    refund_minor = case when p_approve then refund_minor end,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, app.membership_id(v.org_id), case when p_approve then 'refund_approved' else 'refund_declined' end,
      v_note, case when p_approve then v.refund_minor end);
  perform app.notify(v.org_id, array[v.requester_id], case when p_approve then 'refund_approved' else 'refund_declined' end,
    p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.refund_' || case when p_approve then 'approved' else 'declined' end,
    'request', p_id, null, jsonb_build_object('number', v.number), v_note);
end $$;

-- The requester has sent the money back.
create function public.mark_refund_made(p_id uuid, p_lock integer, p_paid_on date, p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_ref text := nullif(btrim(coalesce(p_reference, '')), ''); v_today date;
begin
  v := app.lock_own_request(p_id, p_lock);
  if v.status <> 'refund_approved' then raise exception 'request_locked' using errcode = '22023'; end if;
  v_today := app.today(v.org_id);
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_today - 366 then
    raise exception 'invalid_paid_on' using errcode = '22023';
  end if;
  if char_length(coalesce(v_ref, '')) > 200 then raise exception 'note_too_long' using errcode = '22023'; end if;
  update public.requests set status = 'refund_made', refund_paid_on = p_paid_on, refund_reference = v_ref,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, v.requester_id, 'refund_made', v_ref, v.refund_minor);
  perform app.notify(v.org_id, array(select app.department_approvers(v.org_id, v.department_id, v.requester_id)
      union select unnest(app.request_payers(p_id))), 'refund_made', p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.refund_made', 'request', p_id, null,
    jsonb_build_object('number', v.number, 'amount_minor', v.refund_minor, 'paid_on', p_paid_on, 'reference', v_ref));
end $$;

-- The approver, or Finance, confirms the money arrived. The request ends.
create function public.confirm_refund(p_id uuid, p_lock integer) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_me uuid;
begin
  v := app.lock_request(p_id, p_lock);
  v_me := app.membership_id(v.org_id);
  if v_me = v.requester_id or not (app.is_request_approver(v) or app.has_perm(v.org_id, 'payments.record')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.status <> 'refund_made' then raise exception 'stale_request' using errcode = '22023'; end if;
  update public.requests set status = 'refunded', closed_at = now(), lock_version = lock_version + 1
    where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, amount_minor)
    values (v.org_id, p_id, v_me, 'refund_confirmed', v.refund_minor);
  perform app.notify(v.org_id, array[v.requester_id] || app.request_payers(p_id), 'refund_confirmed', p_id,
    app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.refunded', 'request', p_id, null,
    jsonb_build_object('number', v.number, 'amount_minor', v.refund_minor));
end $$;

-- p_rows: [{title, purpose, department, category, provision, quantity, unit_price_minor, needed_by, supplier}]
-- Every row is sent for approval, or none is. Approvers get one notice per department instead of one per request.
create function public.import_requests(p_org uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
      or coalesce(r ->> 'needed_by', '') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$' then
      raise exception 'invalid_import' using errcode = '22023';
    end if;
    v_saved := public.save_request(p_org, null, (r ->> 'department')::uuid, nullif(r ->> 'category', '')::uuid,
      left(r ->> 'title', 120), left(r ->> 'purpose', 2000), nullif(r ->> 'needed_by', '')::date,
      left(coalesce(r ->> 'supplier', ''), 120),
      jsonb_build_array(jsonb_build_object('description', left(r ->> 'title', 200),
        'quantity', (r ->> 'quantity')::numeric, 'unit_price_minor', (r ->> 'unit_price_minor')::bigint)),
      null, r ->> 'provision');
    update public.requests set import_batch = v_batch where id = (v_saved ->> 'id')::uuid;
    perform public.submit_request((v_saved ->> 'id')::uuid, (v_saved ->> 'version')::integer);
  end loop;
  perform set_config('app.quiet_notify', 'off', true);
  for d in select department_id, count(*)::integer as n from public.requests
    where org_id = p_org and requester_id = v_me and import_batch = v_batch group by department_id loop
    perform app.notify(p_org, array(select app.department_approvers(p_org, d.department_id, v_me)), 'requests_imported', null,
      jsonb_build_object('requester', app.member_name(v_me), 'count', d.n,
        'title', d.n || case when d.n = 1 then ' request' else ' requests' end));
  end loop;
  select count(*) into v_count from public.requests where requester_id = v_me and import_batch = v_batch;
  perform app.write_audit(p_org, 'request.imported', 'request', null, null,
    jsonb_build_object('batch', v_batch, 'rows', v_count));
  return jsonb_build_object('batch', v_batch, 'count', v_count);
end $$;

do $$
declare f text;
begin
  foreach f in array array['change_request(uuid, integer, text)', 'reopen_request(uuid, integer, text)',
    'request_refund(uuid, integer, text)', 'decide_refund(uuid, integer, boolean, text)',
    'mark_refund_made(uuid, integer, date, text)', 'confirm_refund(uuid, integer)', 'import_requests(uuid, jsonb)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['is_request_approver(public.requests)', 'can_refund(public.requests)',
    'cancel_approval(uuid)', 'post_request_message(public.requests, text)', 'lock_request(uuid, integer)',
    'request_payers(uuid)'] loop
    execute format('revoke execute on function app.%s from public, anon, authenticated', f);
  end loop;
end $$;
