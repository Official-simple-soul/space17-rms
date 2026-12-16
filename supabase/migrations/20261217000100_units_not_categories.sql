-- Categories are gone: units (departments) already say what spending is for. Expenses no longer need
-- one, and budget against spending is one comparison per unit for the month. Old category data is kept.

update public.permissions set description = 'Manage reference numbering' where key = 'config.manage';

-- A sent expense needs a unit, a date and an amount, but no longer a category.
alter table public.expense_lines drop constraint expense_lines_check2;
alter table public.expense_lines add constraint expense_lines_complete check (
  status in ('draft', 'cancelled')
  or (department_id is not null and expense_date is not null and total_minor > 0 and submitted_at is not null));

CREATE OR REPLACE FUNCTION public.save_expense(p_org uuid, p_id uuid, p_category uuid, p_department uuid, p_request uuid, p_date date, p_description text, p_seller text, p_location text, p_phone text, p_funding text, p_no_receipt boolean, p_reason text, p_items jsonb, p_lock integer, p_receipt_kind text DEFAULT NULL::text, p_voucher integer DEFAULT NULL::integer)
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
    if v.submitted_at is not null and (p_department is null or p_date is null) then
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

-- One line per unit: everything budgeted for the month against everything its report shows spent.
create or replace function app.budget_variances(p_org uuid, p_department uuid, p_month date, p_report uuid)
returns table (category_key text, category text, budgeted bigint, spent bigint, flagged boolean,
  note text, noted_by text, noted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with x as (
    select
      (select coalesce(sum(coalesce(r.approved_minor, r.total_minor)), 0)::bigint from public.requests r
        where r.org_id = p_org and r.department_id = p_department and r.budget_month = p_month
          and app.budget_agreed(r.status)) as budgeted,
      (select coalesce(sum(l.total_minor), 0)::bigint from public.expense_lines l
        where p_report is not null and l.report_id = p_report and app.expense_counts(l.status)) as spent
  )
  select 'total', 'Total', x.budgeted, x.spent,
    app.budget_sent(p_org, p_month) and (
      (x.budgeted = 0 and x.spent > 0)
      or (x.budgeted > 0 and abs(x.spent - x.budgeted) * 100 > o.variance_pct * x.budgeted)),
    n.note, case when n.explained_by is not null then app.member_name(n.explained_by) end, n.explained_at
  from x
  join public.organisations o on o.id = p_org
  left join public.report_variance_notes n on n.report_id = p_report and n.category_key = 'total'
  where x.budgeted > 0 or x.spent > 0
$$;

-- The units the caller belongs to: where they may add expenses.
create function public.my_departments(p_org uuid) returns table (id uuid, name text)
language sql stable security definer set search_path = '' as $$
  select d.id, d.name from public.department_members dm
  join public.departments d on d.id = dm.department_id and d.archived_at is null
  where dm.org_id = p_org and dm.membership_id = app.membership_id(p_org)
  order by d.name
$$;
revoke execute on function public.my_departments(uuid) from public, anon, authenticated;
grant execute on function public.my_departments(uuid) to authenticated;
