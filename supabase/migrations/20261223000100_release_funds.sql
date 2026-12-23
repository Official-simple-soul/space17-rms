-- Funds are released by finance, then disbursed by the approver.
--
-- Approved -> Funds released (finance, one request or many at once) -> Disbursed, or Delivered for an item
-- (the approver) -> Received (the requester confirms). Finance can mark an approved request Needs review
-- with a question in the request's conversation; an approver answers there, or returns it to the requester.
-- A release is a payment of the full approved amount, so the money each unit received is counted as before.
-- Recording part of the money is gone: record_payment is replaced by release_funds.

alter table public.requests drop constraint requests_status_check;
alter table public.requests add constraint requests_status_check check (status in ('draft', 'pending', 'returned',
  'rejected', 'approved', 'needs_review', 'funds_released', 'part_paid', 'paid', 'received', 'accounted', 'closed',
  'cancelled', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded'));

alter table public.requests
  add column disbursed_by uuid,
  add column disbursed_at timestamptz,
  add column disbursement_note text check (char_length(disbursement_note) <= 500),
  add foreign key (org_id, disbursed_by) references public.memberships (org_id, id);

alter table public.request_events drop constraint request_events_type_check;
alter table public.request_events add constraint request_events_type_check check (type in ('submitted', 'approved',
  'returned', 'rejected', 'withdrawn', 'reassigned', 'commented', 'paid', 'payment_voided', 'payment_confirmed',
  'handed_over', 'item_received', 'reminded', 'edited', 'reopened', 'refund_requested', 'refund_approved',
  'refund_declined', 'refund_made', 'refund_confirmed', 'priority_urgent', 'priority_normal', 'priority_low',
  'funds_released', 'disbursed', 'needs_review'));

-- Money already given went straight to the requester: it counts as disbursed when it was recorded.
update public.requests r set disbursed_at = p.created_at, disbursed_by = p.recorded_by
from (select distinct on (request_id) request_id, created_at, recorded_by from public.payments
  where request_id is not null and status = 'recorded' order by request_id, created_at) p
where p.request_id = r.id and r.provision = 'money';

drop function public.record_payment(uuid, integer, bigint, date, text, boolean, text, text, text);


CREATE OR REPLACE FUNCTION app.refresh_payment_status(p_request uuid)
 RETURNS requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_paid bigint := app.paid_minor(p_request); v_status text;
begin
  select * into v from public.requests where id = p_request;
  v_status := case
    when v_paid = 0 then 'approved'
    when v_paid < v.approved_minor then 'part_paid'
    when v.provision = 'provide' or v.disbursed_at is null then 'funds_released'
    when exists (select 1 from public.payments p where p.request_id = p_request and p.status = 'recorded'
      and not exists (select 1 from public.payment_confirmations c where c.payment_id = p.id)) then 'paid'
    else 'received' end;
  update public.requests set status = v_status, lock_version = lock_version + 1,
    disbursed_at = case when v_paid > 0 then disbursed_at end, disbursed_by = case when v_paid > 0 then disbursed_by end,
    closed_at = case when v_status = 'closed' then now() end
    where id = p_request returning * into v;
  return v;
end $function$;


-- Released and waiting for an approver: to send the money on, or to buy and deliver the item.
create or replace function app.ready_to_hand_over(p public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.status = 'funds_released'
$$;

-- The approvers of the request's unit send the money on or deliver the item; finance doesn't.
create or replace function app.can_hand_over(p public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.membership_id(p.org_id) is not null and app.membership_id(p.org_id) is distinct from p.requester_id
    and app.has_perm(p.org_id, 'requests.approve', p.department_id)
$$;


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
    or ((p.status in ('approved', 'needs_review', 'funds_released', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded')
        or exists (select 1 from public.payments pm where pm.request_id = p.id))
      and (app.has_perm(p.org_id, 'payments.record') or app.has_perm(p.org_id, 'payments.void')))
    or exists (
      select 1 from public.approval_runs ru join public.approval_steps st on st.run_id = ru.id
      where ru.request_id = p.id and (
        exists (select 1 from public.approval_actions a where a.step_id = st.id and a.membership_id = v_me)
        or (st.status = 'active' and app.can_act(st.id, v_me))));
end $function$;

CREATE OR REPLACE FUNCTION app.can_set_priority(p requests)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.status in ('pending', 'approved', 'needs_review', 'part_paid') and app.membership_id(p.org_id) is distinct from p.requester_id
    and (app.is_request_approver(p) or exists (
      select 1 from public.approval_runs ru join public.approval_steps st on st.run_id = ru.id
      where ru.request_id = p.id and ru.status = 'active' and st.status = 'active'
        and app.can_act(st.id, app.membership_id(p.org_id))))
$function$;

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
          or (v_pay and (r.status in ('approved', 'needs_review', 'funds_released', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'bought', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made', 'refunded')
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

CREATE OR REPLACE FUNCTION public.linkable_requests(p_org uuid)
 RETURNS TABLE(id uuid, number text, title text, department_id uuid, category_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- Money given to the caller, or an item the caller can provide and is buying for someone.
  select r.id, r.number, r.title, r.department_id, r.category_id from public.requests r
  where r.org_id = p_org and (
      (r.provision = 'money' and r.requester_id = app.membership_id(p_org)
        and r.status in ('approved', 'part_paid', 'paid', 'received'))
      or (r.provision = 'provide' and r.status in ('approved', 'funds_released', 'handed_over') and app.can_hand_over(r)))
  order by r.submitted_at desc limit 200
$function$;

CREATE OR REPLACE FUNCTION public.void_payment(p_id uuid, p_lock integer, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; pay public.payments; v_me uuid;
begin
  select r.* into v from public.requests r join public.payments p on p.request_id = r.id where p.id = p_id for update of r;
  if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform app.require_perm(v.org_id, 'payments.void');
  v_me := app.membership_id(v.org_id);
  if v_me = v.requester_id then raise exception 'own_payment' using errcode = '42501'; end if;
  if v.lock_version is distinct from p_lock then raise exception 'stale_request' using errcode = '22023'; end if;
  if v.status not in ('funds_released', 'part_paid', 'paid', 'received') then raise exception 'void_closed' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.payments set status = 'voided', voided_by = v_me, voided_at = now(), void_reason = btrim(p_reason)
    where id = p_id and status = 'recorded' returning * into pay;
  if pay.id is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  insert into public.request_events (org_id, request_id, actor_id, type, step_name, body, amount_minor)
    values (v.org_id, v.id, v_me, 'payment_voided', pay.number, btrim(p_reason), pay.amount_minor);
  v := app.refresh_payment_status(v.id);
  perform app.notify(v.org_id, array[v.requester_id, pay.recorded_by], 'payment_voided', v.id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'payment.voided', 'payment', p_id, jsonb_build_object('status', 'recorded'),
    jsonb_build_object('number', pay.number, 'amount_minor', pay.amount_minor), btrim(p_reason));
end $function$;

CREATE OR REPLACE FUNCTION public.hand_over_item(p_id uuid, p_lock integer, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_me uuid; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v from public.requests where id = p_id for update;
  if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(v.org_id);
  if not app.can_hand_over(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v.lock_version is distinct from p_lock then raise exception 'stale_request' using errcode = '22023'; end if;
  if v.provision is distinct from 'provide' or not app.ready_to_hand_over(v) then raise exception 'not_ready' using errcode = '22023'; end if;
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'note_too_long' using errcode = '22023'; end if;
  update public.requests set status = 'handed_over', handed_over_by = v_me, handed_over_at = now(), handover_note = v_note,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body) values (v.org_id, p_id, v_me, 'handed_over', v_note);
  perform app.notify(v.org_id, array[v.requester_id], 'item_handed_over', p_id,
    app.request_payload(v) || jsonb_build_object('actor', app.member_name(v_me)));
  perform app.write_audit(v.org_id, 'request.handed_over', 'request', p_id, null, jsonb_build_object('number', v.number), v_note);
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
  -- Money released to the approver is confirmed once the approver has sent it on.
  if v.provision is distinct from 'money' or v.status in ('approved', 'needs_review', 'funds_released') then
    raise exception 'not_disbursed' using errcode = '22023';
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
    'refund_confirmed', 'requests_imported', 'funds_released', 'request_disbursed', 'request_needs_review') then
    insert into public.email_outbox (notification_id) values (new.id);
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.reveal_bank_account(p_request uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_number text; b public.bank_accounts;
begin
  select * into v from public.requests where id = p_request;
  if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
  -- Only the approver who sends the released money on to the requester needs the account number.
  -- Approvers don't use two-step verification, so each reveal is recorded instead.
  if v.requester_id = app.membership_id(v.org_id) then raise exception 'own_payment' using errcode = '42501'; end if;
  if not app.can_hand_over(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v.provision is distinct from 'money' or not app.ready_to_hand_over(v) then
    raise exception 'not_payable' using errcode = '22023';
  end if;
  select * into b from public.bank_accounts where membership_id = v.requester_id;
  select decrypted_secret into v_number from vault.decrypted_secrets where id = b.secret_id;
  if v_number is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform app.write_audit(v.org_id, 'bank_details.revealed', 'bank_account', v.requester_id, null,
    jsonb_build_object('request', v.number, 'owner', app.member_name(v.requester_id), 'last_digits', b.last_digits));
  return v_number;
end $function$;

CREATE OR REPLACE FUNCTION app.reminder_targets(p requests, OUT waiting_for text, OUT step text, OUT people uuid[])
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p.status = 'pending' then
    waiting_for := 'approval';
    select string_agg(st.name, ', ' order by st.position) into step
    from public.approval_steps st
    join public.approval_runs ru on ru.id = st.run_id and ru.request_id = p.id and ru.status = 'active'
    where st.status = 'active';
    people := array(
      select distinct x
      from public.approval_steps st
      join public.approval_runs ru on ru.id = st.run_id and ru.request_id = p.id and ru.status = 'active'
      cross join lateral unnest(app.first_responders(array(
        select h from app.run_step_approvers(st.id) h
        where h is distinct from p.requester_id
          and not exists (select 1 from public.approval_actions aa where aa.step_id = st.id and aa.membership_id = h)),
        p.org_id, 'requests.approve', p.department_id)) x
      where st.status = 'active');
  elsif p.status in ('approved', 'part_paid') then
    waiting_for := 'payment';
    step := 'Funds release';
    people := array(select h from app.permission_holders(p.org_id, 'payments.record') h where h is distinct from p.requester_id);
  elsif p.status = 'needs_review' then
    waiting_for := 'review';
    step := 'Review';
    people := array(select h from app.department_approvers(p.org_id, p.department_id, p.requester_id) h);
  elsif app.ready_to_hand_over(p) then
    waiting_for := case when p.provision = 'provide' then 'items' else 'disbursement' end;
    step := case when p.provision = 'provide' then 'Delivery' else 'Disbursement' end;
    people := array(select h from app.department_approvers(p.org_id, p.department_id, p.requester_id) h);
  end if;
  if coalesce(cardinality(people), 0) = 0 then waiting_for := null; step := null; people := null; end if;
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
      and r.status in ('pending', 'approved', 'needs_review', 'funds_released', 'part_paid', 'paid', 'received', 'handed_over', 'refund_requested', 'refund_approved', 'refund_made')),
    (select count(*) from public.requests r where r.org_id = p_org and r.requester_id = v_me and r.status = 'returned'),
    (select count(*) from public.payments p join public.requests r on r.id = p.request_id
      where r.org_id = p_org and r.requester_id = v_me and p.status = 'recorded'
        and r.status in ('part_paid', 'paid', 'received')
        and not exists (select 1 from public.payment_confirmations c where c.payment_id = p.id))
    + (select count(*) from public.payments p where p.org_id = p_org and p.expense_line_id is not null
      and p.payee_membership_id = v_me and p.status = 'recorded'
      and not exists (select 1 from public.payment_confirmations c where c.payment_id = p.id)),
    case when app.has_perm(p_org, 'payments.record') then (select count(*) from public.requests r
      where r.org_id = p_org and r.status in ('approved', 'needs_review', 'part_paid') and r.requester_id <> v_me)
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

CREATE OR REPLACE FUNCTION app.request_detail(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_me uuid; v_pay boolean;
begin
  v := app.get_visible_request(p_id);
  v_me := app.membership_id(v.org_id);
  v_pay := app.has_perm(v.org_id, 'payments.record') and v_me is distinct from v.requester_id
    and v.status in ('approved', 'needs_review', 'part_paid');
  return app.request_json(p_id) || jsonb_build_object(
    'attachments', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'mime', a.mime,
      'size', a.size, 'field_key', a.field_key) order by a.created_at), '[]'::jsonb) from public.attachments a
      where a.request_id = p_id and a.payment_id is null and a.ready_at is not null and a.removed_at is null),
    'paid_minor', app.paid_minor(p_id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'number', p.number, 'payee', p.payee_name,
      'amount_minor', p.amount_minor, 'paid_on', p.paid_on, 'method', p.method, 'reference', p.reference, 'note', p.note,
      'status', p.status, 'recorded_by', app.member_name(p.recorded_by), 'void_reason', p.void_reason,
      'confirmed_at', (select c.confirmed_at from public.payment_confirmations c where c.payment_id = p.id),
      'can_add_proof', coalesce(p.recorded_by = v_me and p.status = 'recorded', false),
      'proofs', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'mime', a.mime, 'size', a.size,
        'field_key', null) order by a.created_at), '[]'::jsonb) from public.attachments a
        where a.payment_id = p.id and a.ready_at is not null and a.removed_at is null)
      ) order by p.created_at), '[]'::jsonb) from public.payments p where p.request_id = p_id),
    'can_release', v_pay,
    'can_flag', v_pay and v.status in ('approved', 'part_paid'),
    'can_disburse', v.provision = 'money' and app.ready_to_hand_over(v) and app.can_hand_over(v),
    'disbursement', case when v.disbursed_at is not null then jsonb_build_object('by', app.member_name(v.disbursed_by),
      'at', v.disbursed_at, 'note', v.disbursement_note) end,
    'can_void', app.has_perm(v.org_id, 'payments.void') and v_me is distinct from v.requester_id
      and v.status in ('funds_released', 'part_paid', 'paid', 'received'),
    'bank', case when v.provision = 'money' and app.ready_to_hand_over(v) and app.can_hand_over(v) then (select jsonb_build_object('bank_name', b.bank_name, 'account_name', b.account_name,
      'last_digits', b.last_digits, 'updated_at', b.updated_at) from public.bank_accounts b where b.membership_id = v.requester_id) end,
    'provision', v.provision,
    'handover', case when v.handed_over_at is not null then jsonb_build_object('by', app.member_name(v.handed_over_by),
      'at', v.handed_over_at, 'note', v.handover_note, 'received_at', v.item_received_at) end,
    'can_hand_over', v.provision = 'provide' and app.ready_to_hand_over(v) and app.can_hand_over(v),
    'can_confirm_item', v_me = v.requester_id and v.status = 'handed_over',
    'needs_bank', v.provision = 'money' and v_me = v.requester_id and v.status in ('approved', 'needs_review', 'part_paid', 'funds_released')
      and not exists (select 1 from public.bank_accounts b where b.membership_id = v_me));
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
    'can_reopen', app.is_request_approver(v) and (v.status = 'needs_review' or (v.provision = 'money' and v.status in ('part_paid', 'paid'))),
    'can_refund', v_me = v.requester_id and app.can_refund(v),
    'can_decide_refund', app.is_request_approver(v) and v.status = 'refund_requested',
    'can_mark_refund', v_me = v.requester_id and v.status = 'refund_approved',
    'can_confirm_refund', v.status = 'refund_made' and v_me is distinct from v.requester_id
      and (app.is_request_approver(v) or app.has_perm(v.org_id, 'payments.record')),
    'priority', v.priority, 'priority_reason', v.priority_reason, 'can_set_priority', app.can_set_priority(v),
    'budget_month', v.budget_month,
    'added_after_budget', v.status <> 'draft' and app.added_after_budget(v));
end $function$;

CREATE OR REPLACE FUNCTION public.reopen_request(p_id uuid, p_lock integer, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.requests; v_note text := btrim(coalesce(p_note, ''));
begin
  v := app.lock_request(p_id, p_lock);
  if not app.is_request_approver(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if not (v.status = 'needs_review' or (v.provision = 'money' and v.status in ('part_paid', 'paid'))) then
    raise exception 'request_locked' using errcode = '22023';
  end if;
  if char_length(v_note) not between 5 and 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.requests set status = 'returned', decided_at = null, lock_version = lock_version + 1
    where id = p_id returning * into v;
  perform app.post_request_message(v, v_note);
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, app.membership_id(v.org_id), 'reopened', v_note, nullif(app.paid_minor(p_id), 0));
  perform app.notify(v.org_id, array[v.requester_id], 'request_reopened', p_id, app.request_payload(v));
  perform app.write_audit(v.org_id, 'request.reopened', 'request', p_id, null, jsonb_build_object('number', v.number), v_note);
end $function$;

-- Finance releases the full approved amount of each request to its approvers. Several at once: any
-- that can't be released stops the whole release, so nothing is half done.
create function public.release_funds(p_org uuid, p_ids uuid[], p_paid_on date, p_method text, p_reference text,
  p_note text) returns integer
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_me uuid; v_today date; v_id uuid; v_amount bigint; v_number text; v_pay uuid;
  v_count integer := 0;
begin
  perform app.require_perm(p_org, 'payments.record');
  v_me := app.membership_id(p_org);
  if coalesce(cardinality(p_ids), 0) not between 1 and 200 then raise exception 'invalid_selection' using errcode = '22023'; end if;
  select (now() at time zone timezone)::date into v_today from public.organisations where id = p_org;
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_today - 366 then
    raise exception 'invalid_paid_on' using errcode = '22023';
  end if;
  for v_id in select distinct x from unnest(p_ids) x order by x loop
    select * into v from public.requests where id = v_id and org_id = p_org for update;
    if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
    if v_me = v.requester_id then raise exception 'own_payment' using errcode = '42501'; end if;
    if v.status not in ('approved', 'needs_review', 'part_paid') then raise exception 'not_payable' using errcode = '22023'; end if;
    v_amount := coalesce(v.approved_minor, 0) - app.paid_minor(v_id);
    v_number := null;
    -- An item already in stock costs nothing: it is released without money.
    if v_amount > 0 then
      v_number := app.next_number(p_org, 'payment');
      insert into public.payments (org_id, number, request_id, payee_name, amount_minor, paid_on, method, reference, note,
        recorded_by)
      values (p_org, v_number, v_id, 'Approver', v_amount, p_paid_on, p_method, nullif(btrim(p_reference), ''),
        nullif(btrim(p_note), ''), v_me) returning id into v_pay;
      perform app.write_audit(p_org, 'payment.recorded', 'payment', v_pay, null,
        jsonb_build_object('number', v_number, 'request', v.number, 'amount_minor', v_amount, 'payee', 'Approver',
          'method', p_method));
    end if;
    update public.requests set status = 'funds_released', disbursed_at = null, disbursed_by = null,
      disbursement_note = null, lock_version = lock_version + 1 where id = v_id returning * into v;
    insert into public.request_events (org_id, request_id, actor_id, type, step_name, amount_minor)
      values (p_org, v_id, v_me, 'funds_released', v_number, nullif(v_amount, 0));
    perform app.notify(p_org, array(select app.department_approvers(p_org, v.department_id, v.requester_id)),
      'funds_released', v_id, app.request_payload(v) || jsonb_build_object('actor', app.member_name(v_me)));
    perform app.write_audit(p_org, 'request.funds_released', 'request', v_id, null,
      jsonb_build_object('number', v.number, 'amount_minor', v_amount));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- Everything in a month's budget that is ready, for the whole organisation or one unit. Requests that
-- need review, and the caller's own, are left for later.
create function public.release_budget(p_org uuid, p_month date, p_paid_on date, p_method text, p_reference text,
  p_note text, p_department uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[];
begin
  perform app.require_perm(p_org, 'payments.record');
  v_ids := array(select r.id from public.requests r where r.org_id = p_org and r.budget_month = p_month
    and (p_department is null or r.department_id = p_department) and r.status in ('approved', 'part_paid')
    and r.requester_id is distinct from app.membership_id(p_org) limit 200);
  if cardinality(v_ids) = 0 then raise exception 'nothing_to_release' using errcode = '22023'; end if;
  return public.release_funds(p_org, v_ids, p_paid_on, p_method, p_reference, p_note);
end $$;

-- Requests waiting for funds, by budget: each unit in each month.
create function public.list_release_budgets(p_org uuid)
returns table (month date, department_id uuid, department text, requests bigint, ready bigint, needs_review bigint,
  amount_minor bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org);
begin
  perform app.require_payments(p_org);
  return query
  select r.budget_month, r.department_id, coalesce(d.name, ''), count(*),
    count(*) filter (where r.status <> 'needs_review' and r.requester_id is distinct from v_me),
    count(*) filter (where r.status = 'needs_review'),
    coalesce(sum(coalesce(r.approved_minor, 0) - app.paid_minor(r.id))
      filter (where r.status <> 'needs_review' and r.requester_id is distinct from v_me), 0)::bigint
  from public.requests r left join public.departments d on d.id = r.department_id
  where r.org_id = p_org and r.status in ('approved', 'needs_review', 'part_paid')
  group by r.budget_month, r.department_id, d.name
  order by r.budget_month desc, lower(coalesce(d.name, ''));
end $$;

drop function public.list_payable(uuid, text, uuid, text, boolean, integer, integer);
create function public.list_payable(p_org uuid, p_search text default '', p_department uuid default null,
  p_sort text default null, p_desc boolean default false, p_limit integer default 20, p_offset integer default 0,
  p_status text default null, p_month date default null)
returns table (id uuid, number text, title text, requester text, department text, approved_minor bigint, paid_minor bigint,
  needed_by date, decided_at timestamptz, is_own boolean, total bigint, priority text, status text, provision text,
  budget_month date)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_payments(p_org);
  return query
  with due as (
    select r.*, app.member_name(r.requester_id) as who, coalesce(d.name, '') as department_name, app.paid_minor(r.id) as paid
    from public.requests r left join public.departments d on d.id = r.department_id
    where r.org_id = p_org and r.status in ('approved', 'needs_review', 'part_paid')
      and (p_status is null or (p_status = 'needs_review') = (r.status = 'needs_review'))
      and (p_department is null or r.department_id = p_department)
      and (p_month is null or r.budget_month = p_month)
  )
  select f.id, f.number, f.title, f.who, f.department_name, f.approved_minor, f.paid, f.needed_by, f.decided_at,
    coalesce(f.requester_id = app.membership_id(p_org), false), count(*) over (), f.priority, f.status,
    coalesce(f.provision, 'money'), f.budget_month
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
end $$;

-- Finance has a question before releasing. It goes in the request's conversation, for everyone to see.
create function public.flag_request(p_id uuid, p_lock integer, p_question text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_me uuid; v_question text := btrim(coalesce(p_question, ''));
begin
  v := app.lock_request(p_id, p_lock);
  perform app.require_perm(v.org_id, 'payments.record');
  v_me := app.membership_id(v.org_id);
  if v_me = v.requester_id then raise exception 'own_payment' using errcode = '42501'; end if;
  if v.status not in ('approved', 'part_paid') then raise exception 'request_locked' using errcode = '22023'; end if;
  if char_length(v_question) not between 5 and 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.requests set status = 'needs_review', lock_version = lock_version + 1 where id = p_id returning * into v;
  perform app.post_request_message(v, v_question);
  insert into public.request_events (org_id, request_id, actor_id, type, body)
    values (v.org_id, p_id, v_me, 'needs_review', v_question);
  perform app.notify(v.org_id, array(select app.department_approvers(v.org_id, v.department_id, v.requester_id)),
    'request_needs_review', p_id, app.request_payload(v) || jsonb_build_object('actor', app.member_name(v_me)));
  perform app.write_audit(v.org_id, 'request.needs_review', 'request', p_id, null, jsonb_build_object('number', v.number),
    v_question);
end $$;

-- The approver has sent the released money to the requester. The requester then confirms it.
create function public.disburse_request(p_id uuid, p_lock integer, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_me uuid; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v := app.lock_request(p_id, p_lock);
  if not app.can_hand_over(v) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v.provision is distinct from 'money' or not app.ready_to_hand_over(v) then
    raise exception 'not_ready' using errcode = '22023';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'note_too_long' using errcode = '22023'; end if;
  v_me := app.membership_id(v.org_id);
  update public.requests set status = 'paid', disbursed_by = v_me, disbursed_at = now(), disbursement_note = v_note,
    lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.request_events (org_id, request_id, actor_id, type, body, amount_minor)
    values (v.org_id, p_id, v_me, 'disbursed', v_note, app.paid_minor(p_id));
  perform app.notify(v.org_id, array[v.requester_id], 'request_disbursed', p_id,
    app.request_payload(v) || jsonb_build_object('actor', app.member_name(v_me)));
  perform app.write_audit(v.org_id, 'request.disbursed', 'request', p_id, null, jsonb_build_object('number', v.number),
    v_note);
end $$;

revoke execute on function public.release_funds(uuid, uuid[], date, text, text, text) from public, anon;
revoke execute on function public.release_budget(uuid, date, date, text, text, text, uuid) from public, anon;
revoke execute on function public.list_release_budgets(uuid) from public, anon;
revoke execute on function public.list_payable(uuid, text, uuid, text, boolean, integer, integer, text, date) from public, anon;
revoke execute on function public.flag_request(uuid, integer, text) from public, anon;
revoke execute on function public.disburse_request(uuid, integer, text) from public, anon;
grant execute on function public.release_funds(uuid, uuid[], date, text, text, text) to authenticated;
grant execute on function public.release_budget(uuid, date, date, text, text, text, uuid) to authenticated;
grant execute on function public.list_release_budgets(uuid) to authenticated;
grant execute on function public.list_payable(uuid, text, uuid, text, boolean, integer, integer, text, date) to authenticated;
grant execute on function public.flag_request(uuid, integer, text) to authenticated;
grant execute on function public.disburse_request(uuid, integer, text) to authenticated;
