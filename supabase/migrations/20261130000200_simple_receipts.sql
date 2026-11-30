-- Receipts, simplified. The app records a receipt photo for each expense: either the seller's own
-- receipt or one of the organisation's numbered vouchers, which the head of department hands out.
-- From a set amount (₦20,000 to start) a receipt is required; below it, a reason is needed if there is none.
-- Voucher numbers can't repeat within a department, and gaps must be explained before a report goes to Finance.
-- The organisation-issued Cash Purchase Receipt and its AI wording help are removed.

-- 1. Remove the Cash Purchase Receipt and the AI wording help.
drop function if exists public.receipts_to_issue(uuid);
drop function if exists public.list_internal_receipts(uuid);
drop function if exists public.issue_internal_receipt(uuid, integer, text);
drop function if exists public.void_internal_receipt(uuid, text);
drop function if exists public.get_internal_receipt(uuid);
drop function if exists public.verify_internal_receipt(text);
drop function if exists public.start_receipt_draft(uuid);
drop function if exists public.finish_receipt_draft(uuid, boolean, text, integer, integer);
drop function if exists app.can_issue_receipt(public.expense_lines);
drop table if exists public.internal_receipts cascade;
drop function if exists app.guard_internal_receipt();
delete from public.ai_usage where feature = 'receipt_description';

create or replace function app.evidence_of(p_line uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when app.has_vendor_receipt(p_line) then 'vendor_receipt' else 'missing' end
$$;

CREATE OR REPLACE FUNCTION app.seed_roles_before_ai(p_org uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into public.roles (org_id, name, system_key) values
    (p_org, 'Organisation admin', 'admin'),
    (p_org, 'Finance', 'finance'),
    (p_org, 'Approver', 'approver'),
    (p_org, 'Auditor', 'auditor'),
    (p_org, 'Head of department', 'hod'),
    (p_org, 'Staff', 'staff');

  insert into public.role_permissions (org_id, role_id, permission_key, scope)
  select p_org, r.id, v.key, v.scope
  from (values
    ('admin', 'org.manage', 'org'), ('admin', 'members.manage', 'org'),
    ('admin', 'roles.manage', 'org'), ('admin', 'config.manage', 'org'),
    ('admin', 'requests.view', 'org'), ('admin', 'expenses.view', 'org'),
    ('admin', 'reports.view', 'org'), ('admin', 'exports.create', 'org'),
    ('admin', 'audit.view', 'org'), ('admin', 'requests.approve', 'org'), ('admin', 'expenses.accept', 'org'),
    ('admin', 'reports.review', 'org'),
    ('finance', 'requests.view', 'org'), ('finance', 'payments.record', 'org'),
    ('finance', 'payments.void', 'org'), ('finance', 'expenses.view', 'org'),
    ('finance', 'reports.view', 'org'), ('finance', 'reports.review', 'org'),
    ('finance', 'periods.close', 'org'), ('finance', 'exports.create', 'org'),
    ('approver', 'requests.view', 'department'), ('approver', 'requests.approve', 'department'),
    ('approver', 'expenses.view', 'department'), ('approver', 'expenses.accept', 'department'),
    ('auditor', 'requests.view', 'org'), ('auditor', 'expenses.view', 'org'),
    ('auditor', 'reports.view', 'org'), ('auditor', 'exports.create', 'org'),
    ('auditor', 'audit.view', 'org'),
    ('hod', 'requests.view', 'department'), ('hod', 'requests.approve', 'department'), ('hod', 'expenses.view', 'department'),
    ('hod', 'expenses.accept', 'department'), ('hod', 'reports.view', 'department'),
    ('hod', 'reports.submit', 'department'), ('hod', 'exports.create', 'department')
  ) as v (role_key, key, scope)
  join public.roles r on r.org_id = p_org and r.system_key = v.role_key;

  insert into public.role_permissions (org_id, role_id, permission_key, scope)
  select p_org, r.id, k, 'own'
  from public.roles r
  cross join unnest(array['requests.create', 'requests.view', 'expenses.create', 'expenses.view']) as k
  where r.org_id = p_org and r.system_key in ('admin', 'finance', 'approver', 'hod', 'staff');
end $function$;

create or replace function app.seed_roles(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.seed_roles_before_ai(p_org);
end $$;

delete from public.role_permissions where permission_key in ('receipts.issue', 'receipts.void', 'ai.use');
delete from public.permissions where key in ('receipts.issue', 'receipts.void', 'ai.use');
delete from public.number_counters where document_type = 'internal_receipt';
delete from public.number_sequences where document_type = 'internal_receipt';

CREATE OR REPLACE FUNCTION app.seed_numbering()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into public.number_sequences (org_id, document_type, prefix) values
    (new.id, 'request', 'REQ'), (new.id, 'report', 'RPT'),
    (new.id, 'payment', 'PAY');
  return new;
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
    cross join lateral (select sum(e.total_minor) as sum, count(*) as n, count(*) filter (where (not exists (select 1 from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt' and a.ready_at is not null and a.removed_at is null))) as miss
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
    sum(e.total_minor)::bigint, count(*)::int, count(*) filter (where (not exists (select 1 from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt' and a.ready_at is not null and a.removed_at is null)))::int
  from public.expense_lines e
  join public.departments d on d.id = e.department_id
  left join public.categories c on c.id = e.category_id
  where e.org_id = p_org and e.status in ('accepted', 'locked') and e.expense_date >= v_from
    and (v_all or e.department_id = any (v_depts))
  group by 1, 2, 3, 4
  order by 1, 3, 4;
end $function$;


-- 2. The receipt rule and voucher numbers.
alter table public.organisations
  add column receipt_required_from_minor bigint not null default 2000000 check (receipt_required_from_minor >= 0);

alter table public.expense_lines
  add column receipt_kind text check (receipt_kind in ('seller', 'voucher')),
  add column voucher_number integer check (voucher_number between 1 and 999999999);
create index expense_lines_voucher_idx on public.expense_lines (department_id, voucher_number) where voucher_number is not null;

-- Gaps in a department's voucher numbers that its head has explained ("spoiled", "new booklet" ...).
create table public.voucher_gaps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  department_id uuid not null,
  from_number integer not null,
  to_number integer not null,
  reason text not null check (char_length(btrim(reason)) between 5 and 500),
  report_id uuid not null,
  explained_by uuid not null,
  explained_at timestamptz not null default now(),
  check (to_number >= from_number),
  foreign key (org_id, department_id) references public.departments (org_id, id),
  foreign key (org_id, report_id) references public.reports (org_id, id),
  foreign key (org_id, explained_by) references public.memberships (org_id, id)
);
create index voucher_gaps_department_idx on public.voucher_gaps (department_id, from_number);
alter table public.voucher_gaps enable row level security;
revoke all on public.voucher_gaps from anon, authenticated;

-- Voucher numbers a department has used on expenses that were sent.
create function app.department_vouchers(p_department uuid) returns setof integer
language sql stable security definer set search_path = '' as $$
  select distinct e.voucher_number from public.expense_lines e
  where e.department_id = p_department and e.voucher_number is not null
    and e.status not in ('draft', 'rejected', 'cancelled')
$$;

-- Runs of missing numbers between the lowest and highest voucher used, not yet explained.
create function app.unexplained_voucher_gaps(p_department uuid)
returns table (from_number integer, to_number integer)
language sql stable security definer set search_path = '' as $$
  with used as (select v from app.department_vouchers(p_department) v),
  bounds as (select min(v) lo, max(v) hi from used),
  missing as (
    select n from bounds, generate_series(bounds.lo, least(bounds.hi, bounds.lo + 100000)) n
    where not exists (select 1 from used where v = n)
      and not exists (select 1 from public.voucher_gaps g where g.department_id = p_department
        and n between g.from_number and g.to_number)
  ), runs as (select n, n - row_number() over (order by n) as grp from missing)
  select min(n)::int, max(n)::int from runs group by grp order by 1
$$;

drop function public.save_expense(uuid, uuid, uuid, uuid, uuid, date, text, text, text, text, text, boolean, text, jsonb, integer);
CREATE FUNCTION public.save_expense(p_org uuid, p_id uuid, p_category uuid, p_department uuid, p_request uuid, p_date date, p_description text, p_seller text, p_location text, p_phone text, p_funding text, p_no_receipt boolean, p_reason text, p_items jsonb, p_lock integer, p_receipt_kind text DEFAULT NULL::text, p_voucher integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v public.expense_lines; v_id uuid := p_id; v_total numeric;
begin
  if not app.has_perm(p_org, 'expenses.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_receipt_kind is not null and p_receipt_kind not in ('seller', 'voucher') then
    raise exception 'invalid_receipt_kind' using errcode = '22023';
  end if;
  if p_voucher is not null and p_voucher not between 1 and 999999999 then
    raise exception 'invalid_voucher' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  if p_department is not null and not exists (select 1 from public.department_members dm
    where dm.org_id = p_org and dm.membership_id = v_me and dm.department_id = p_department) then
    raise exception 'department_missing' using errcode = '22023';
  end if;
  if p_category is not null and not exists (select 1 from public.expense_categories(p_org) c
    where c.id = p_category and (p_department is null or p_department = any (c.departments))) then
    raise exception 'category_unavailable' using errcode = '22023';
  end if;
  if p_request is not null and not exists (select 1 from public.linkable_requests(p_org) r where r.id = p_request) then
    raise exception 'request_unavailable' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.expense_lines (org_id, entered_by) values (p_org, v_me) returning id into v_id;
  else
    v := app.lock_own_expense(p_id, p_lock);
    if v.org_id <> p_org or v.status not in ('draft', 'returned') then
      raise exception 'expense_locked' using errcode = '22023';
    end if;
    -- Submitted details stay complete while they are being corrected.
    if v.submitted_at is not null and (p_category is null or p_department is null or p_date is null) then
      raise exception 'expense_incomplete' using errcode = '22023';
    end if;
    delete from public.expense_items where expense_line_id = p_id;
  end if;
  insert into public.expense_items (org_id, expense_line_id, position, description, quantity, unit_price_minor)
  select p_org, v_id, i.n, btrim(coalesce(i.description, '')), coalesce(i.quantity, 0), coalesce(i.unit_price_minor, 0)
  from rows from (jsonb_to_recordset(p_items) as (description text, quantity numeric, unit_price_minor bigint))
    with ordinality as i (description, quantity, unit_price_minor, n);
  select coalesce(sum(line_total_minor), 0) into v_total from public.expense_items where expense_line_id = v_id;
  if v_total > 900000000000000 or (v.submitted_at is not null and v_total <= 0) then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  update public.expense_lines set category_id = p_category, department_id = p_department, request_id = p_request,
    expense_date = p_date, description = btrim(coalesce(p_description, '')), seller_name = btrim(coalesce(p_seller, '')),
    seller_location = nullif(btrim(p_location), ''), seller_phone = nullif(btrim(p_phone), ''),
    funding = p_funding, paid_by_membership_id = case when p_funding = 'personal' then v_me end,
    no_receipt = coalesce(p_no_receipt, false), no_receipt_reason = nullif(btrim(p_reason), ''),
    receipt_kind = case when coalesce(p_no_receipt, false) then null else p_receipt_kind end,
    voucher_number = case when not coalesce(p_no_receipt, false) and p_receipt_kind = 'voucher' then p_voucher end,
    total_minor = v_total::bigint, lock_version = case when p_id is null then 1 else lock_version + 1 end
    where id = v_id returning * into v;
  return jsonb_build_object('id', v_id, 'version', v.lock_version);
end $function$;

revoke execute on function public.save_expense(uuid, uuid, uuid, uuid, uuid, date, text, text, text, text, text, boolean, text, jsonb, integer, text, integer) from public, anon, authenticated;
grant execute on function public.save_expense(uuid, uuid, uuid, uuid, uuid, date, text, text, text, text, text, boolean, text, jsonb, integer, text, integer) to authenticated;

CREATE OR REPLACE FUNCTION public.submit_expense(p_id uuid, p_lock integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.expense_lines; v_dept uuid; v_today date;
begin
  select department_id into v_dept from public.expense_lines where id = p_id;
  if v_dept is not null then perform app.lock_department(v_dept); end if;
  v := app.lock_own_expense(p_id, p_lock);
  if not app.has_perm(v.org_id, 'expenses.create', null, v.entered_by) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.status not in ('draft', 'returned') then raise exception 'expense_locked' using errcode = '22023'; end if;
  if v.department_id is null then raise exception 'department_missing' using errcode = '22023'; end if;
  if not exists (select 1 from public.expense_categories(v.org_id) c
    where c.id = v.category_id and v.department_id = any (c.departments)) then
    raise exception 'category_unavailable' using errcode = '22023';
  end if;
  v_today := app.today(v.org_id);
  if v.expense_date is null or v.expense_date > v_today or v.expense_date < v_today - 366 then
    raise exception 'invalid_expense_date' using errcode = '22023';
  end if;
  if char_length(v.description) < 3 or char_length(v.seller_name) < 2
    or v.seller_phone !~ '^\+?[0-9 ()-]{7,20}$' then
    raise exception 'expense_incomplete' using errcode = '22023';
  end if;
  if v.total_minor <= 0 or exists (select 1 from public.expense_items i where i.expense_line_id = p_id
    and (char_length(i.description) < 2 or i.quantity <= 0 or i.unit_price_minor <= 0)) then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  if v.request_id is not null and not exists (select 1 from public.linkable_requests(v.org_id) r
    where r.id = v.request_id and r.department_id = v.department_id) then
    raise exception 'request_unavailable' using errcode = '22023';
  end if;
  if v.no_receipt then
    if v.total_minor >= (select receipt_required_from_minor from public.organisations where id = v.org_id) then
      raise exception 'receipt_required_amount' using errcode = '22023';
    end if;
    if app.has_vendor_receipt(p_id) then raise exception 'receipt_conflict' using errcode = '22023'; end if;
    if char_length(coalesce(v.no_receipt_reason, '')) < 5 then raise exception 'reason_required' using errcode = '22023'; end if;
  elsif not app.has_vendor_receipt(p_id) then
    raise exception 'receipt_required' using errcode = '22023';
  elsif v.receipt_kind is null then
    raise exception 'receipt_kind_missing' using errcode = '22023';
  elsif v.receipt_kind = 'voucher' and v.voucher_number is null then
    raise exception 'voucher_missing' using errcode = '22023';
  elsif v.receipt_kind = 'voucher' and v.voucher_number in (select app.department_vouchers(v.department_id)) then
    raise exception 'voucher_used' using errcode = '22023';
  end if;
  if not exists (select 1 from app.department_holders(v.org_id, 'reports.submit', v.department_id)) then
    raise exception 'no_head' using errcode = '22023';
  end if;
  update public.expense_lines set status = 'submitted', submitted_at = now(), lock_version = lock_version + 1
    where id = p_id returning * into v;
  insert into public.expense_events (org_id, expense_line_id, actor_id, type) values (v.org_id, p_id, v.entered_by, 'submitted');
  perform app.write_audit(v.org_id, 'expense.submitted', 'expense', p_id, null, jsonb_build_object('total_minor', v.total_minor));
  -- A head's own lines go straight into the report; Finance still reviews them.
  if app.has_perm(v.org_id, 'expenses.accept', v.department_id) then
    perform app.accept_line(v);
    return 'accepted';
  end if;
  perform app.notify_about(v.org_id, app.first_responders(array(select app.department_holders(v.org_id, 'expenses.accept', v.department_id)),
      v.org_id, 'expenses.accept', v.department_id),
    'expense_submitted', p_id, null, app.expense_payload(v));
  return 'submitted';
end $function$;

CREATE OR REPLACE FUNCTION public.import_expenses(p_org uuid, p_rows jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_me uuid := app.membership_id(p_org); v_batch uuid := gen_random_uuid(); r jsonb; v_id uuid;
begin
  if not app.has_perm(p_org, 'expenses.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'invalid_import' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) is distinct from 'object' or coalesce(r ->> 'funding', '') not in ('department', 'personal')
      or (r ->> 'amount_minor') !~ '^[0-9]{1,15}$' or (r ->> 'amount_minor')::bigint <= 0 then
      raise exception 'invalid_import' using errcode = '22023';
    end if;
    v_id := (public.save_expense(p_org, null, (r ->> 'category')::uuid, (r ->> 'department')::uuid, null,
      (r ->> 'date')::date, left(r ->> 'description', 200), left(r ->> 'seller', 120), null, left(r ->> 'phone', 20),
      r ->> 'funding', coalesce((r ->> 'no_receipt')::boolean, false), left(r ->> 'reason', 500),
      jsonb_build_array(jsonb_build_object('description', left(r ->> 'description', 200), 'quantity', 1,
        'unit_price_minor', (r ->> 'amount_minor')::bigint)), null, r ->> 'receipt_kind',
      (case when (r ->> 'voucher') ~ '^[0-9]{1,9}$' then (r ->> 'voucher')::int end)) ->> 'id')::uuid;
    update public.expense_lines set import_batch = v_batch where id = v_id;
  end loop;
  perform app.write_audit(p_org, 'expense.imported', 'expense', null, null,
    jsonb_build_object('batch', v_batch, 'rows', jsonb_array_length(p_rows)));
  return v_batch;
end $function$;

CREATE OR REPLACE FUNCTION public.get_expense(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.expense_lines; v_me uuid;
begin
  select * into e from public.expense_lines where id = p_id;
  if e.id is null or not app.can_view_expense(e) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(e.org_id);
  return app.expense_with_repayment(p_id) || jsonb_build_object(
    'receipt_kind', e.receipt_kind,
    'voucher_number', e.voucher_number,
    'receipt_required_from_minor', (select receipt_required_from_minor from public.organisations where id = e.org_id));
end $function$;

CREATE OR REPLACE FUNCTION public.submit_report(p_id uuid, p_lock integer, p_confirm_missing boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.reports; pe public.report_periods; v_me uuid; v_total bigint; v_missing bigint; v_name text;
begin
  v := app.lock_report(p_id, p_lock);
  v_me := app.membership_id(v.org_id);
  select * into pe from public.report_periods where id = v.period_id;
  if pe.month > app.today(v.org_id) then raise exception 'invalid_month' using errcode = '22023'; end if;
  select coalesce(sum(total_minor), 0), count(*) filter (where app.evidence_of(id) = 'missing') into v_total, v_missing
    from public.expense_lines where report_id = p_id;
  if v_missing > 0 and not coalesce(p_confirm_missing, false) then raise exception 'missing_evidence' using errcode = '22023'; end if;
  -- Every gap in the department's voucher numbers needs a reason first.
  if exists (select 1 from app.unexplained_voucher_gaps(v.department_id)) then
    raise exception 'voucher_gaps' using errcode = '22023';
  end if;
  -- Someone other than the submitter must be able to review it.
  if not exists (select 1 from app.department_holders(v.org_id, 'reports.review', v.department_id) h where h <> v_me) then
    raise exception 'no_reviewer' using errcode = '22023';
  end if;
  update public.reports set status = 'under_review', number = coalesce(number, app.next_number(org_id, 'report')),
    submitted_by = v_me, submitted_at = now(), lock_version = lock_version + 1 where id = p_id returning * into v;
  insert into public.report_events (org_id, report_id, actor_id, type, body) values (v.org_id, p_id, v_me, 'submitted',
    case when v_missing > 0 then v_missing || ' without a receipt' end);
  select name into v_name from public.departments where id = v.department_id;
  perform app.notify_about(v.org_id, array(select app.department_holders(v.org_id, 'reports.review', v.department_id)),
    'report_submitted', null, p_id, jsonb_build_object('number', v.number,
      'title', v_name || ', ' || to_char(pe.month, 'FMMonth YYYY'), 'actor', app.member_name(v_me)));
  perform app.write_audit(v.org_id, 'report.submitted', 'report', p_id, null,
    jsonb_build_object('number', v.number, 'total_minor', v_total, 'missing', v_missing));
end $function$;

CREATE OR REPLACE FUNCTION public.get_report(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.reports; v_me uuid;
begin
  select * into r from public.reports where id = p_id;
  if r.id is null or not app.can_view_report(r) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(r.org_id);
  return app.report_with_review(p_id) || jsonb_build_object(
    'adjustments', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'amount_minor', a.amount_minor, 'reason', a.reason,
      'status', a.status, 'proposed_by', app.member_name(a.proposed_by), 'proposed_at', a.proposed_at,
      'decided_by', case when a.decided_by is not null then app.member_name(a.decided_by) end, 'decided_at', a.decided_at,
      'decision_note', a.decision_note,
      'can_decide', a.status = 'proposed' and a.proposed_by <> v_me and app.has_perm(r.org_id, 'reports.review'))
      order by a.proposed_at), '[]'::jsonb) from public.report_adjustments a where a.report_id = p_id),
    'adjusted_minor', (select coalesce(sum(a.amount_minor), 0) from public.report_adjustments a
      where a.report_id = p_id and a.status = 'approved'),
    'can_adjust', r.status = 'approved' and v_me is not null and app.has_perm(r.org_id, 'reports.review'),
    'period_closed', (select pe.status = 'closed' from public.report_periods pe where pe.id = r.period_id),
    'voucher_gaps', (select coalesce(jsonb_agg(jsonb_build_object('from', g.from_number, 'to', g.to_number)
      order by g.from_number), '[]'::jsonb) from app.unexplained_voucher_gaps(r.department_id) g),
    'explained_gaps', (select coalesce(jsonb_agg(jsonb_build_object('from', g.from_number, 'to', g.to_number,
      'reason', g.reason, 'by', app.member_name(g.explained_by), 'at', g.explained_at) order by g.from_number), '[]'::jsonb)
      from public.voucher_gaps g where g.report_id = p_id),
    'can_explain_gaps', app.can_edit_report(r) and app.has_perm(r.org_id, 'reports.submit', r.department_id));
end $function$;


-- The head explains a run of missing voucher numbers while the report is with them.
create function public.explain_voucher_gap(p_report uuid, p_from integer, p_to integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.reports;
begin
  select * into r from public.reports where id = p_report for update;
  if r.id is null or not app.can_view_report(r) then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not app.has_perm(r.org_id, 'reports.submit', r.department_id) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if not app.can_edit_report(r) then raise exception 'report_locked' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then raise exception 'reason_required' using errcode = '22023'; end if;
  if not exists (select 1 from app.unexplained_voucher_gaps(r.department_id) g
    where p_from >= g.from_number and p_to <= g.to_number and p_from <= p_to) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  insert into public.voucher_gaps (org_id, department_id, from_number, to_number, reason, report_id, explained_by)
  values (r.org_id, r.department_id, p_from, p_to, btrim(p_reason), p_report, app.membership_id(r.org_id));
  update public.reports set lock_version = lock_version + 1 where id = p_report;
  perform app.write_audit(r.org_id, 'report.voucher_gap_explained', 'report', p_report, null,
    jsonb_build_object('from', p_from, 'to', p_to, 'reason', btrim(p_reason)));
end $$;

-- Admins set the amount from which a receipt is required.
create function public.set_receipt_threshold(p_org uuid, p_minor bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old bigint;
begin
  perform app.require_perm(p_org, 'org.manage');
  if p_minor is null or p_minor < 0 or p_minor > 100000000000 then raise exception 'invalid_amount' using errcode = '22023'; end if;
  select receipt_required_from_minor into v_old from public.organisations where id = p_org for update;
  update public.organisations set receipt_required_from_minor = p_minor where id = p_org;
  perform app.write_audit(p_org, 'organisation.receipt_threshold', 'organisation', p_org,
    jsonb_build_object('minor', v_old), jsonb_build_object('minor', p_minor));
end $$;

revoke execute on all functions in schema app from public, anon;
do $$
declare f text;
begin
  foreach f in array array['explain_voucher_gap(uuid, integer, integer, text)', 'set_receipt_threshold(uuid, bigint)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
