-- Reminders: the person who asked can remind whoever their request is waiting for (the approvers, or
-- finance once it is approved), once a day, after it has waited a day without anything happening.

alter table public.request_events drop constraint request_events_type_check;
alter table public.request_events add constraint request_events_type_check check (type in ('submitted', 'approved',
  'returned', 'rejected', 'withdrawn', 'reassigned', 'commented', 'paid', 'payment_voided', 'payment_confirmed',
  'handed_over', 'item_received', 'reminded'));

-- What the request is waiting for, and who can move it on. Nothing when it is waiting for no one.
create function app.reminder_targets(p public.requests, out waiting_for text, out step text, out people uuid[])
language plpgsql stable security definer set search_path = '' as $$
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
  elsif p.provision = 'money' and p.status in ('approved', 'part_paid') then
    waiting_for := 'payment';
    step := 'Payment';
    people := array(select h from app.permission_holders(p.org_id, 'payments.record') h where h is distinct from p.requester_id);
  elsif app.ready_to_hand_over(p) then
    waiting_for := 'items';
    step := 'Hand-over';
    people := array(
      select h from app.permission_holders(p.org_id, 'payments.record') h where h is distinct from p.requester_id
      union
      select h from app.department_approvers(p.org_id, p.department_id, p.requester_id) h);
  end if;
  if coalesce(cardinality(people), 0) = 0 then waiting_for := null; step := null; people := null; end if;
end $$;

-- When the next reminder may be sent: a day after the last thing that happened, or the last reminder.
create function app.next_reminder_at(p public.requests) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce(max(e.created_at), p.submitted_at, p.created_at) + interval '1 day'
  from public.request_events e
  where e.request_id = p.id and e.type <> 'commented'
$$;

-- For the request page: shown only to the person who asked.
create function app.reminder_state(p public.requests) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare t record;
begin
  if app.membership_id(p.org_id) is distinct from p.requester_id then return null; end if;
  t := app.reminder_targets(p);
  if t.waiting_for is null then return null; end if;
  return jsonb_build_object('waiting_for', t.waiting_for, 'step', t.step, 'next_at', app.next_reminder_at(p),
    'can_send', app.next_reminder_at(p) <= now(),
    'last_at', (select max(created_at) from public.request_events where request_id = p.id and type = 'reminded'));
end $$;

create function public.send_request_reminder(p_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v public.requests; v_me uuid; t record; v_sent integer;
begin
  select * into v from public.requests where id = p_id for update;
  if v.id is null or not app.can_view_request(v) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(v.org_id);
  if v_me is distinct from v.requester_id then raise exception 'not_allowed' using errcode = '42501'; end if;
  t := app.reminder_targets(v);
  if t.waiting_for is null then raise exception 'nothing_to_remind' using errcode = '22023'; end if;
  if app.next_reminder_at(v) > now() then raise exception 'reminder_too_soon' using errcode = '22023'; end if;

  insert into public.request_events (org_id, request_id, actor_id, type, step_name)
    values (v.org_id, v.id, v_me, 'reminded', t.step);
  perform app.notify(v.org_id, t.people, 'request_reminder', v.id,
    app.request_payload(v) || jsonb_build_object('waiting_for', t.waiting_for));
  v_sent := cardinality(t.people);
  perform app.write_audit(v.org_id, 'request.reminded', 'request', v.id, null,
    jsonb_build_object('number', v.number, 'waiting_for', t.waiting_for, 'people', v_sent));
  return v_sent;
end $$;

-- The request page shows when a reminder can be sent.
create or replace function public.get_request(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
    'reminder', app.reminder_state(v));
end $$;

-- Reminders are emailed as well. Same list as before, plus request_reminder.
create or replace function app.queue_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type in ('approval_needed', 'request_approved', 'request_returned', 'request_rejected', 'payment_recorded',
    'payment_voided', 'bank_details_changed', 'join_request', 'expense_returned', 'expense_rejected', 'report_submitted',
    'report_due_soon', 'report_due_today', 'report_late', 'request_question', 'report_approved', 'report_returned',
    'line_question', 'item_handed_over', 'repayment_recorded', 'request_reminder') then
    insert into public.email_outbox (notification_id) values (new.id);
  end if;
  return new;
end $$;

revoke execute on function app.reminder_targets(public.requests), app.next_reminder_at(public.requests),
  app.reminder_state(public.requests) from public, anon, authenticated;
revoke execute on function public.send_request_reminder(uuid), public.get_request(uuid) from public, anon, authenticated;
grant execute on function public.send_request_reminder(uuid), public.get_request(uuid) to authenticated;
