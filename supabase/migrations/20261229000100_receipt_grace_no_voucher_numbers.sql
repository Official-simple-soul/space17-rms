-- 1. A grace period for receipts. Expenses bought before an organisation's
--    receipts_optional_before date can go without a receipt at any amount (a reason is still
--    asked for). ACAEDF's December 2026 is a trial month, so it runs to 1 January 2027.
-- 2. Voucher numbers are no longer asked for or checked. Whether it's a receipt or a voucher
--    is still recorded; the numbers already stored are kept but not used.

alter table public.organisations add column receipts_optional_before date;
comment on column public.organisations.receipts_optional_before is
  'Expenses dated before this day may go without a receipt, whatever the amount.';
grant select (receipts_optional_before) on public.organisations to authenticated;
update public.organisations set receipts_optional_before = date '2027-01-01' where slug = 'acaedf';

create or replace function app.receipts_optional(p_org uuid, p_date date) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_date < (select receipts_optional_before from public.organisations where id = p_org), false);
$$;
revoke execute on function app.receipts_optional(uuid, date) from public, anon, authenticated;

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
    if v.total_minor >= (select receipt_required_from_minor from public.organisations where id = v.org_id)
      and not app.receipts_optional(v.org_id, v.expense_date) then
      raise exception 'receipt_required_amount' using errcode = '22023';
    end if;
    if app.has_vendor_receipt(p_id) then raise exception 'receipt_conflict' using errcode = '22023'; end if;
    if char_length(coalesce(v.no_receipt_reason, '')) < 5 then raise exception 'reason_required' using errcode = '22023'; end if;
  elsif not app.has_vendor_receipt(p_id) then
    raise exception 'receipt_required' using errcode = '22023';
  elsif v.receipt_kind is null then
    raise exception 'receipt_kind_missing' using errcode = '22023';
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
  -- Every budget line spent well over or under what was budgeted.
  if exists (select 1 from app.report_variances(v) x where x.flagged and x.note is null) then
    raise exception 'variance_unexplained' using errcode = '22023';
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
