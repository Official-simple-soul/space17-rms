-- Only what a unit sends through "Send monthly budget" is in a budget. Every other request, such as
-- something urgent that comes up during the month, is an ordinary request: it is approved and paid
-- as before, but it is not on the Budget page, in the budget sent to the funder, or released with it.
-- Requests made before this change are ordinary requests.

alter table public.requests add column in_budget boolean not null default false;
create index requests_in_budget_idx on public.requests (org_id, budget_month) where in_budget;

-- A budget item added after that month's budget was sent.
create or replace function app.added_after_budget(r public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select r.in_budget and app.unit_in_budget(r.department_id) and app.budget_sent(r.org_id, r.budget_month) and not exists (
    select 1 from public.budget_sends s where s.org_id = r.org_id and s.month = r.budget_month
      and s.items @> jsonb_build_array(jsonb_build_object('id', r.id)))
$$;

create or replace function app.budget_items(p_org uuid, p_month date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'number', r.number, 'title', r.title, 'purpose', r.purpose, 'status', r.status,
      'provision', r.provision, 'department', d.name, 'category', c.name, 'requester', app.member_name(r.requester_id),
      'needed_by', r.needed_by, 'supplier', nullif(r.preferred_supplier, ''), 'submitted_at', r.submitted_at,
      'total_minor', r.total_minor, 'approved_minor', r.approved_minor,
      'added_after_budget', app.added_after_budget(r),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity,
          'unit_price_minor', i.unit_price_minor, 'line_total_minor', i.line_total_minor,
          'approved_minor', i.approved_minor) order by i.position), '[]'::jsonb)
        from public.request_items i where i.request_id = r.id)
    ) order by d.name nulls last, r.submitted_at nulls last, r.created_at), '[]'::jsonb)
  from public.requests r
  left join public.departments d on d.id = r.department_id
  left join public.categories c on c.id = r.category_id
  where r.org_id = p_org and r.budget_month = p_month and r.in_budget and r.status <> 'draft'
    and coalesce(d.in_budget, true)
$$;

create or replace function public.send_budget(p_org uuid, p_month date, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org); v_month date := date_trunc('month', p_month)::date;
  v_this date := app.this_month(p_org); v_items jsonb; v_total bigint; v_version integer;
begin
  perform app.require_perm(p_org, 'budgets.manage', false);
  if v_month not between (v_this - interval '1 month')::date and (v_this + interval '2 months')::date then
    raise exception 'invalid_budget_month' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) > 500 then raise exception 'invalid_note' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || v_month::text, 0));
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'title', r.title,
      'department', d.name, 'status', r.status, 'total_minor', r.total_minor,
      'amount_minor', case when r.status in ('pending', 'returned') then r.total_minor
        else coalesce(r.approved_minor, r.total_minor) end) order by d.name, r.number), '[]'::jsonb),
    coalesce(sum(case when r.status in ('pending', 'returned') then r.total_minor
      else coalesce(r.approved_minor, r.total_minor) end), 0)
    into v_items, v_total
  from public.requests r left join public.departments d on d.id = r.department_id
  where r.org_id = p_org and r.budget_month = v_month and r.in_budget and app.budget_open(r.status)
    and coalesce(d.in_budget, true);
  if jsonb_array_length(v_items) = 0 then raise exception 'budget_empty' using errcode = '22023'; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.budget_sends where org_id = p_org and month = v_month;
  insert into public.budget_sends (org_id, month, version, sent_by, note, total_minor, items)
    values (p_org, v_month, v_version, v_me, nullif(btrim(coalesce(p_note, '')), ''), v_total, v_items);
  perform app.write_audit(p_org, 'budget.sent', 'budget', null, null,
    jsonb_build_object('month', v_month, 'version', v_version, 'items', jsonb_array_length(v_items), 'total_minor', v_total));
  return jsonb_build_object('version', v_version, 'count', jsonb_array_length(v_items), 'total_minor', v_total);
end $$;

-- Budget against actual: what was budgeted is only what was sent as the budget.
create or replace function app.budget_variances(p_org uuid, p_department uuid, p_month date, p_report uuid)
returns table (category_key text, category text, budgeted bigint, spent bigint, flagged boolean,
  note text, noted_by text, noted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with x as (
    select
      app.unit_in_budget(p_department) as in_budget,
      (select coalesce(sum(coalesce(r.approved_minor, r.total_minor)), 0)::bigint from public.requests r
        where r.org_id = p_org and r.department_id = p_department and r.budget_month = p_month and r.in_budget
          and app.budget_agreed(r.status) and app.unit_in_budget(p_department)) as budgeted,
      (select coalesce(sum(l.total_minor), 0)::bigint from public.expense_lines l
        where p_report is not null and l.report_id = p_report and app.expense_counts(l.status)) as spent
  )
  select 'total', 'Total', x.budgeted, x.spent,
    x.in_budget and app.budget_sent(p_org, p_month) and (
      (x.budgeted = 0 and x.spent > 0)
      or (x.budgeted > 0 and abs(x.spent - x.budgeted) * 100 > o.variance_pct * x.budgeted)),
    n.note, case when n.explained_by is not null then app.member_name(n.explained_by) end, n.explained_at
  from x
  join public.organisations o on o.id = p_org
  left join public.report_variance_notes n on n.report_id = p_report and n.category_key = 'total'
  where x.budgeted > 0 or x.spent > 0
$$;

CREATE OR REPLACE FUNCTION public.get_month_report(p_org uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_month date := date_trunc('month', p_month)::date;
begin
  perform app.require_perm(p_org, 'budgets.manage', false);
  return jsonb_build_object(
    'month', v_month,
    'currency', (select currency from public.organisations where id = p_org),
    'variance_pct', (select variance_pct from public.organisations where id = p_org),
    'budget_sent', app.budget_sent(p_org, v_month),
    'units', (select coalesce(jsonb_agg(u order by u ->> 'department'), '[]'::jsonb) from (
      select jsonb_build_object(
        'department', d.name, 'in_budget', d.in_budget,
        'budget_minor', (select coalesce(sum(coalesce(r.approved_minor, r.total_minor)), 0) from public.requests r
          where r.org_id = p_org and r.department_id = d.id and r.budget_month = v_month and r.in_budget and app.budget_agreed(r.status) and d.in_budget),
        'brought_forward_minor', b.released - b.given_back - b.spent - b.corrections,
        'released_minor', m.released, 'confirmed_minor', m.confirmed, 'given_back_minor', m.given_back,
        'spent_minor', m.spent, 'corrections_minor', m.corrections, 'personal_minor', m.personal,
        'carried_forward_minor', (b.released - b.given_back - b.spent - b.corrections)
          + m.released - m.given_back - m.spent - m.corrections,
        'report', (select jsonb_build_object('id', rp.id, 'number', rp.number, 'status', rp.status,
            'submitted_at', rp.submitted_at)
          from public.reports rp join public.report_periods pe on pe.id = rp.period_id
          where rp.department_id = d.id and pe.org_id = p_org and pe.month = v_month),
        'expenses', (select count(*) from public.expense_lines l join public.reports rp on rp.id = l.report_id
          join public.report_periods pe on pe.id = rp.period_id
          where rp.department_id = d.id and pe.month = v_month and app.expense_counts(l.status)),
        'missing_receipts', (select count(*) from public.expense_lines l join public.reports rp on rp.id = l.report_id
          join public.report_periods pe on pe.id = rp.period_id
          where rp.department_id = d.id and pe.month = v_month and app.expense_counts(l.status)
            and app.evidence_of(l.id) = 'missing'),
        'variances', (select coalesce(jsonb_agg(jsonb_build_object('category', x.category,
            'budgeted_minor', x.budgeted, 'spent_minor', x.spent, 'flagged', x.flagged, 'note', x.note)), '[]'::jsonb)
          from app.budget_variances(p_org, d.id, v_month, (select rp.id from public.reports rp
            join public.report_periods pe on pe.id = rp.period_id where rp.department_id = d.id and pe.month = v_month)) x)
      ) as u
      from public.departments d
      cross join lateral app.unit_money(p_org, d.id, v_month, false) m
      cross join lateral app.unit_money(p_org, d.id, v_month, true) b
      where d.org_id = p_org and (
        d.archived_at is null
        or exists (select 1 from public.requests r where r.department_id = d.id and r.budget_month = v_month and r.status <> 'draft')
        or exists (select 1 from public.reports rp join public.report_periods pe on pe.id = rp.period_id
          where rp.department_id = d.id and pe.month = v_month)
        or (b.released - b.given_back - b.spent - b.corrections) <> 0)
    ) x),
    'changes', (select coalesce(jsonb_agg(jsonb_build_object(
        'number', r.number, 'title', r.title, 'department', d.name, 'status', r.status,
        'asked_minor', r.total_minor, 'approved_minor', r.approved_minor, 'refund_minor', r.refund_minor,
        'added_after_budget', app.added_after_budget(r),
        'reason', (select e.body from public.request_events e where e.request_id = r.id and e.body is not null
          and e.type in ('rejected', 'withdrawn', 'returned', 'edited', 'reopened', 'approved', 'refund_requested', 'refund_declined')
          order by e.id desc limit 1)
      ) order by d.name, r.number), '[]'::jsonb)
      from public.requests r left join public.departments d on d.id = r.department_id
      where r.org_id = p_org and r.budget_month = v_month and r.in_budget and r.status <> 'draft' and (
        r.status in ('rejected', 'cancelled') or r.refund_minor is not null or app.added_after_budget(r)
        or (app.budget_agreed(r.status) and r.approved_minor is not null and r.approved_minor <> r.total_minor)
        or exists (select 1 from public.request_events e where e.request_id = r.id and e.type in ('edited', 'reopened')))),
    'expenses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'date', l.expense_date, 'department', d.name, 'description', l.description,
        'seller', l.seller_name, 'total_minor', l.total_minor, 'funding', l.funding, 'status', l.status,
        'receipt_kind', l.receipt_kind, 'voucher_number', l.voucher_number, 'evidence', app.evidence_of(l.id),
        'no_receipt_reason', l.no_receipt_reason, 'by', app.member_name(l.entered_by),
        'quantity', (select case when count(*) = 1 then max(i.quantity) end from public.expense_items i
          where i.expense_line_id = l.id),
        'request', (select q.number from public.requests q where q.id = l.request_id),
        'files', (select coalesce(jsonb_agg(jsonb_build_object('path', a.storage_path, 'name', a.file_name, 'mime', a.mime,
            'size', a.size) order by a.created_at), '[]'::jsonb)
          from public.attachments a where a.expense_line_id = l.id and a.removed_at is null and a.ready_at is not null)
      ) order by d.name, l.expense_date, l.created_at), '[]'::jsonb)
      from public.expense_lines l
      join public.reports rp on rp.id = l.report_id join public.report_periods pe on pe.id = rp.period_id
      join public.departments d on d.id = rp.department_id
      where rp.org_id = p_org and pe.month = v_month and app.expense_counts(l.status)));
end $function$;

-- Payments: releasing "by budget" covers budget items only; ordinary requests are released one by one.

create or replace function public.release_budget(p_org uuid, p_month date, p_paid_on date, p_method text, p_reference text,
  p_note text, p_department uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[];
begin
  perform app.require_perm(p_org, 'payments.record');
  v_ids := array(select r.id from public.requests r where r.org_id = p_org and r.in_budget and r.budget_month = p_month
    and (p_department is null or r.department_id = p_department) and r.status in ('approved', 'part_paid')
    and r.requester_id is distinct from app.membership_id(p_org) limit 200);
  if cardinality(v_ids) = 0 then raise exception 'nothing_to_release' using errcode = '22023'; end if;
  return public.release_funds(p_org, v_ids, p_paid_on, p_method, p_reference, p_note);
end $$;

create or replace function public.list_release_budgets(p_org uuid)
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
  where r.org_id = p_org and r.in_budget and r.status in ('approved', 'needs_review', 'part_paid')
  group by r.budget_month, r.department_id, d.name
  order by r.budget_month desc, lower(coalesce(d.name, ''));
end $$;

create or replace function public.list_payable(p_org uuid, p_search text default '', p_department uuid default null,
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
      and (p_month is null or (r.in_budget and r.budget_month = p_month))
  )
  select f.id, f.number, f.title, f.who, f.department_name, f.approved_minor, f.paid, f.needed_by, f.decided_at,
    coalesce(f.requester_id = app.membership_id(p_org), false), count(*) over (), f.priority, f.status,
    coalesce(f.provision, 'money'), case when f.in_budget then f.budget_month end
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

-- Requests show which budget they are in; an ordinary request has none.

drop function public.list_requests(uuid, text, text, text, uuid, uuid, text, boolean, integer, integer, text);

CREATE FUNCTION public.list_requests(p_org uuid, p_view text DEFAULT 'mine'::text, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_department uuid DEFAULT NULL::uuid, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_priority text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, number text, title text, requester text, category text, department text, status text, provision text, total_minor bigint, approved_minor bigint, submitted_at timestamp with time zone, waiting_since timestamp with time zone, updated_at timestamp with time zone, total bigint, priority text, budget_month date)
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
    f.submitted_at, f.activated_at, f.updated_at, count(*) over (), f.priority,
    case when f.in_budget then f.budget_month end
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
    'budget_month', v.budget_month, 'in_budget', v.in_budget,
    'added_after_budget', v.status <> 'draft' and app.added_after_budget(v));
end $function$;

-- A budget upload marks what it creates as budget items.

drop function public.import_requests(uuid, jsonb, jsonb);

create function public.import_requests(p_org uuid, p_rows jsonb, p_job jsonb default null, p_budget boolean default false) returns jsonb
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
    update public.requests set import_batch = v_batch, in_budget = coalesce(p_budget, false) where id = (v_saved ->> 'id')::uuid;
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
    update public.requests set import_batch = v_batch, in_budget = coalesce(p_budget, false) where id = (v_saved ->> 'id')::uuid;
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
    jsonb_build_object('batch', v_batch, 'rows', v_count, 'budget', coalesce(p_budget, false)));
  return jsonb_build_object('batch', v_batch, 'count', v_count);
end $$;

revoke execute on function public.import_requests(uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_requests(uuid, jsonb, jsonb, boolean) to authenticated;
