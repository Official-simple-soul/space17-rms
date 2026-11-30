-- Faster lists and counts. The load test (250 people, a year of activity) showed some pages taking
-- 1-3 seconds because access was checked row by row, reloading every grant each time. These versions
-- work out once per call what the person may see and act on, with the same rules as before.

-- Departments where the signed-in person holds any of these permissions with department scope.
create function app.perm_departments(p_org uuid, p_keys text[]) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct mr.department_id), '{}')
  from public.membership_roles mr
  join public.roles r on r.org_id = mr.org_id and r.id = mr.role_id and r.archived_at is null
  join public.role_permissions rp on rp.role_id = r.id and rp.permission_key = any (p_keys) and rp.scope = 'department'
  where mr.org_id = p_org and mr.membership_id = app.membership_id(p_org) and mr.department_id is not null
    and mr.valid_from <= now() and (mr.valid_until is null or mr.valid_until > now())
$$;

-- Whether the signed-in person holds any of these permissions across the whole organisation.
create function app.perm_org(p_org uuid, p_keys text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.membership_roles mr
    join public.roles r on r.org_id = mr.org_id and r.id = mr.role_id and r.archived_at is null
    join public.role_permissions rp on rp.role_id = r.id and rp.permission_key = any (p_keys) and rp.scope = 'org'
    where mr.org_id = p_org and mr.membership_id = app.membership_id(p_org) and mr.department_id is null
      and mr.valid_from <= now() and (mr.valid_until is null or mr.valid_until > now()))
$$;

-- Every active approval step this member may act on now: the same rule as app.can_act, for all steps at once.
create function app.actionable_steps(p_org uuid, p_member uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  with mine as materialized (
    select g.* from app.current_grants(p_org) g where g.membership_id = p_member
  ), approve as materialized (
    select m.department_id, rp.scope from mine m
    join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = 'requests.approve'
  )
  select st.id from public.approval_steps st
  join public.approval_runs ru on ru.id = st.run_id
  join public.requests r on r.id = ru.request_id
  where p_member is not null and st.org_id = p_org and st.status = 'active' and r.requester_id <> p_member
    and exists (select 1 from approve a where (a.scope = 'org' and a.department_id is null)
      or (a.scope = 'department' and a.department_id = r.department_id))
    and case st.approver_type
      when 'member' then st.membership_id = p_member
      when 'role' then exists (select 1 from mine g where g.role_id = st.role_id
        and (g.department_id is null or g.department_id = r.department_id))
      else true end
    and not exists (select 1 from public.approval_actions a where a.step_id = st.id and a.membership_id = p_member)
$$;

create index if not exists internal_receipts_line_idx on public.internal_receipts (expense_line_id) where status = 'issued';
create index if not exists approval_actions_member_idx on public.approval_actions (membership_id, step_id);
create index if not exists approval_runs_request_idx on public.approval_runs (request_id);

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
      and r.status in ('pending', 'approved', 'part_paid', 'paid', 'received', 'handed_over')),
    (select count(*) from public.requests r where r.org_id = p_org and r.requester_id = v_me and r.status = 'returned'),
    (select count(*) from public.payments p join public.requests r on r.id = p.request_id
      where r.org_id = p_org and r.requester_id = v_me and p.status = 'recorded'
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
          or (v_pay and r.status in ('approved', 'part_paid', 'paid', 'received', 'accounted', 'closed', 'bought', 'handed_over'))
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

CREATE OR REPLACE FUNCTION public.list_expenses(p_org uuid, p_view text DEFAULT 'mine'::text, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_department uuid DEFAULT NULL::uuid, p_evidence text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, description text, seller text, entered_by text, category text, department text, expense_date date, total_minor bigint, funding text, status text, evidence text, flags text[], submitted_at timestamp with time zone, updated_at timestamp with time zone, total bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v_all boolean; v_view uuid[]; v_accept_all boolean; v_accept uuid[]; v_rep_all boolean; v_rep uuid[];
begin
  v_all := app.has_perm(p_org, 'expenses.view') or app.has_support_access(p_org);
  if v_me is null and not v_all then raise exception 'not_allowed' using errcode = '42501'; end if;
  -- Worked out once, instead of for every line: the same rules as app.can_view_expense.
  v_accept_all := app.perm_org(p_org, array['expenses.accept']);
  v_accept := app.perm_departments(p_org, array['expenses.accept']);
  v_view := app.perm_departments(p_org, array['expenses.view', 'expenses.accept']);
  v_rep_all := app.perm_org(p_org, array['reports.view', 'reports.review']);
  v_rep := app.perm_departments(p_org, array['reports.view', 'reports.review']);
  return query
  with found as (
    select e.*, coalesce(c.name, '') as category_name, coalesce(d.name, '') as department_name,
      coalesce(nullif(btrim(pf.full_name), ''), 'Unnamed member') as who,
      case when p_evidence is not null then app.evidence_of(e.id) end as proof
    from public.expense_lines e
    left join public.categories c on c.id = e.category_id
    left join public.departments d on d.id = e.department_id
    left join public.memberships mm on mm.id = e.entered_by
    left join public.profiles pf on pf.user_id = mm.user_id
    where e.org_id = p_org
      and (p_status is null or e.status = p_status)
      and (p_category is null or e.category_id = p_category)
      and (p_department is null or e.department_id = p_department)
      and (p_from is null or e.expense_date >= p_from) and (p_to is null or e.expense_date <= p_to)
      and case p_view
        when 'mine' then e.entered_by = v_me
        when 'inbox' then e.status = 'submitted' and (v_accept_all or e.department_id = any (v_accept))
        when 'all' then e.submitted_at is not null and (v_all or v_accept_all or e.entered_by = v_me or e.department_id = any (v_view)
          or (e.report_id is not null and (v_rep_all or e.department_id = any (v_rep))))
        else false end
  ), matched as (
    select f.*, count(*) over () as n from found f
    where (p_evidence is null or f.proof = p_evidence)
      and app.matches(concat_ws(' ', f.description, f.seller_name, f.who, f.category_name, f.department_name), p_search)
    order by
      case when p_sort = 'amount' and not p_desc then f.total_minor end asc,
      case when p_sort = 'amount' and p_desc then f.total_minor end desc,
      case when p_sort in ('description', 'by', 'category', 'status') and not p_desc then lower(case p_sort
        when 'description' then f.description when 'by' then f.who when 'category' then f.category_name else f.status end) end asc,
      case when p_sort in ('description', 'by', 'category', 'status') and p_desc then lower(case p_sort
        when 'description' then f.description when 'by' then f.who when 'category' then f.category_name else f.status end) end desc,
      case when p_sort = 'date' and not p_desc then f.expense_date end asc,
      case when p_sort = 'date' and p_desc then f.expense_date end desc nulls last,
      case when p_view = 'inbox' then f.submitted_at end asc,
      coalesce(f.submitted_at, f.created_at) desc, f.id
    limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
  )
  select m.id, m.description, m.seller_name, m.who, m.category_name, m.department_name, m.expense_date, m.total_minor, m.funding,
    m.status, app.evidence_of(m.id), app.expense_flags(e), m.submitted_at, m.updated_at, m.n
  from matched m join public.expense_lines e on e.id = m.id
  order by
    case when p_sort = 'amount' and not p_desc then m.total_minor end asc,
    case when p_sort = 'amount' and p_desc then m.total_minor end desc,
    case when p_sort in ('description', 'by', 'category', 'status') and not p_desc then lower(case p_sort
      when 'description' then m.description when 'by' then m.who when 'category' then m.category_name else m.status end) end asc,
    case when p_sort in ('description', 'by', 'category', 'status') and p_desc then lower(case p_sort
      when 'description' then m.description when 'by' then m.who when 'category' then m.category_name else m.status end) end desc,
    case when p_sort = 'date' and not p_desc then m.expense_date end asc,
    case when p_sort = 'date' and p_desc then m.expense_date end desc nulls last,
    case when p_view = 'inbox' then m.submitted_at end asc,
    coalesce(m.submitted_at, m.created_at) desc, m.id;
end $function$;

CREATE OR REPLACE FUNCTION public.spending_summary(p_org uuid, p_months integer DEFAULT 12)
 RETURNS TABLE(month date, department_id uuid, department text, category text, total_minor bigint, lines integer, without_receipt integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_from date; v_all boolean; v_depts uuid[];
begin
  if app.membership_id(p_org) is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  v_all := app.perm_org(p_org, array['reports.view', 'reports.review']);
  v_depts := app.perm_departments(p_org, array['reports.view']);
  v_from := (date_trunc('month', app.today(p_org)) - make_interval(months => least(greatest(coalesce(p_months, 12), 1), 24) - 1))::date;
  return query
  select date_trunc('month', e.expense_date)::date, d.id, d.name, coalesce(c.name, 'No category'),
    sum(e.total_minor)::bigint, count(*)::int, count(*) filter (where (not exists (select 1 from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt' and a.ready_at is not null and a.removed_at is null) and not exists (select 1 from public.internal_receipts ir where ir.expense_line_id = e.id and ir.status = 'issued')))::int
  from public.expense_lines e
  join public.departments d on d.id = e.department_id
  left join public.categories c on c.id = e.category_id
  where e.org_id = p_org and e.status in ('accepted', 'locked') and e.expense_date >= v_from
    and (v_all or e.department_id = any (v_depts))
  group by 1, 2, 3, 4
  order by 1, 3, 4;
end $function$;

CREATE OR REPLACE FUNCTION public.list_reports(p_org uuid, p_search text DEFAULT ''::text, p_status text DEFAULT NULL::text, p_department uuid DEFAULT NULL::uuid, p_month date DEFAULT NULL::date, p_sort text DEFAULT NULL::text, p_desc boolean DEFAULT false, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, number text, department text, month date, due_date date, status text, overdue boolean, total_minor bigint, lines bigint, missing bigint, submitted_at timestamp with time zone, total bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_today date := app.today(p_org);
begin
  if not (app.is_member(p_org) or app.has_support_access(p_org)) then raise exception 'not_allowed' using errcode = '42501'; end if;
  return query
  with found as (
    select r.id, r.number, d.name as department_name, pe.month as period_month, pe.due_date as due, r.status, r.submitted_at as sent,
      coalesce(s.sum, 0)::bigint as amount, s.n, s.miss
    from public.reports r
    join public.report_periods pe on pe.id = r.period_id
    join public.departments d on d.id = r.department_id
    cross join lateral (select sum(e.total_minor) as sum, count(*) as n, count(*) filter (where (not exists (select 1 from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt' and a.ready_at is not null and a.removed_at is null) and not exists (select 1 from public.internal_receipts ir where ir.expense_line_id = e.id and ir.status = 'issued'))) as miss
      from public.expense_lines e where e.report_id = r.id) s
    where r.org_id = p_org and app.can_view_report(r)
      and (p_status is null or r.status = p_status)
      and (p_department is null or r.department_id = p_department)
      and (p_month is null or pe.month = p_month)
  )
  select f.id, f.number, f.department_name, f.period_month, f.due, f.status, f.status in ('draft', 'returned') and f.due < v_today,
    f.amount, f.n, f.miss, f.sent, count(*) over ()
  from found f
  where app.matches(concat_ws(' ', f.number, f.department_name, to_char(f.period_month, 'FMMonth YYYY')), p_search)
  order by
    case when p_sort = 'amount' and not p_desc then f.amount end asc,
    case when p_sort = 'amount' and p_desc then f.amount end desc,
    case when p_sort in ('department', 'status') and not p_desc then lower(case p_sort when 'department' then f.department_name else f.status end) end asc,
    case when p_sort in ('department', 'status') and p_desc then lower(case p_sort when 'department' then f.department_name else f.status end) end desc,
    case when p_sort = 'month' and not p_desc then f.period_month end asc,
    f.period_month desc, f.department_name, f.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end $function$;
