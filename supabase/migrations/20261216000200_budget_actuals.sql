-- Budget against actual spending, money carried from month to month, and the monthly report for the funder.
--
-- Per unit and month:
--   released  = payments recorded on that month's requests
--   given back = refunds confirmed on them
--   spent     = the unit's monthly report: expenses paid from department money, plus approved corrections
--   carried forward = brought forward + released - given back - spent; it becomes next month's brought forward.
-- Expenses staff paid from their own money are repaid separately, so they don't use the unit's money.

-- Statuses that count ------------------------------------------------------------------------------

-- A request whose money was agreed: approved, paid, being refunded and so on.
create function app.budget_agreed(p_status text) returns boolean
language sql immutable set search_path = '' as $$
  select p_status not in ('draft', 'pending', 'returned', 'rejected', 'cancelled')
$$;

-- An expense that counts as spent.
create function app.expense_counts(p_status text) returns boolean
language sql immutable set search_path = '' as $$
  select p_status not in ('rejected', 'cancelled')
$$;

-- Budget against actual, per budget line -----------------------------------------------------------

create table public.report_variance_notes (
  report_id uuid not null references public.reports (id) on delete cascade,
  category_key text not null check (char_length(category_key) <= 40),
  org_id uuid not null references public.organisations (id) on delete cascade,
  note text not null check (char_length(note) between 5 and 500),
  explained_by uuid not null,
  explained_at timestamptz not null default now(),
  primary key (report_id, category_key),
  foreign key (org_id, explained_by) references public.memberships (org_id, id)
);
alter table public.report_variance_notes enable row level security;
revoke all on public.report_variance_notes from public, anon, authenticated;

-- One row per budget line (category) the unit budgeted or spent on in the month. A line needs a reason
-- when the month's budget was sent and spending is off by more than the organisation's threshold,
-- or when it was spent on without being budgeted.
create function app.budget_variances(p_org uuid, p_department uuid, p_month date, p_report uuid)
returns table (category_key text, category text, budgeted bigint, spent bigint, flagged boolean,
  note text, noted_by text, noted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with plan as (
    select coalesce(r.category_id::text, 'none') as k,
      sum(coalesce(r.approved_minor, r.total_minor))::bigint as amount
    from public.requests r
    where r.org_id = p_org and r.department_id = p_department and r.budget_month = p_month
      and app.budget_agreed(r.status)
    group by 1
  ), actual as (
    select coalesce(l.category_id::text, 'none') as k, sum(l.total_minor)::bigint as amount
    from public.expense_lines l
    where p_report is not null and l.report_id = p_report and app.expense_counts(l.status)
    group by 1
  ), lines as (
    select coalesce(p.k, a.k) as k, coalesce(p.amount, 0) as budgeted, coalesce(a.amount, 0) as spent
    from plan p full join actual a on a.k = p.k
  )
  select x.k, coalesce(c.name, 'No category'), x.budgeted, x.spent,
    app.budget_sent(p_org, p_month) and (
      (x.budgeted = 0 and x.spent > 0)
      or (x.budgeted > 0 and abs(x.spent - x.budgeted) * 100 > o.variance_pct * x.budgeted)),
    n.note, case when n.explained_by is not null then app.member_name(n.explained_by) end, n.explained_at
  from lines x
  join public.organisations o on o.id = p_org
  left join public.categories c on c.id::text = x.k
  left join public.report_variance_notes n on n.report_id = p_report and n.category_key = x.k
  order by coalesce(c.name, 'zzz')
$$;

create function app.report_variances(r public.reports)
returns table (category_key text, category text, budgeted bigint, spent bigint, flagged boolean,
  note text, noted_by text, noted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.* from public.report_periods pe
  cross join lateral app.budget_variances(r.org_id, r.department_id, pe.month, r.id) v
  where pe.id = r.period_id
$$;

-- The head explains a line while the report is with them.
create function public.explain_variance(p_report uuid, p_category text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.reports;
begin
  select * into r from public.reports where id = p_report for update;
  if r.id is null or not app.can_view_report(r) then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not app.has_perm(r.org_id, 'reports.submit', r.department_id) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if not app.can_edit_report(r) then raise exception 'report_locked' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_note, ''))) not between 5 and 500 then raise exception 'reason_required' using errcode = '22023'; end if;
  if not exists (select 1 from app.report_variances(r) v where v.category_key = p_category) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  insert into public.report_variance_notes (report_id, category_key, org_id, note, explained_by)
  values (p_report, p_category, r.org_id, btrim(p_note), app.membership_id(r.org_id))
  on conflict (report_id, category_key) do update
    set note = excluded.note, explained_by = excluded.explained_by, explained_at = now();
  update public.reports set lock_version = lock_version + 1 where id = p_report;
  perform app.write_audit(r.org_id, 'report.variance_explained', 'report', p_report, null,
    jsonb_build_object('category', p_category, 'note', btrim(p_note)));
end $$;

create or replace function public.submit_report(p_id uuid, p_lock integer, p_confirm_missing boolean) returns void
language plpgsql security definer set search_path = '' as $$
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
  -- So does every budget line spent well over or under what was budgeted.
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
end $$;

create or replace function public.get_report(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.reports; v_me uuid; v_month date;
begin
  select * into r from public.reports where id = p_id;
  if r.id is null or not app.can_view_report(r) then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_me := app.membership_id(r.org_id);
  select month into v_month from public.report_periods where id = r.period_id;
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
    'can_explain_gaps', app.can_edit_report(r) and app.has_perm(r.org_id, 'reports.submit', r.department_id),
    'budget', case when app.budget_sent(r.org_id, v_month) then jsonb_build_object(
      'variance_pct', (select variance_pct from public.organisations where id = r.org_id),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('key', x.category_key, 'category', x.category,
          'budgeted_minor', x.budgeted, 'spent_minor', x.spent, 'flagged', x.flagged, 'note', x.note,
          'noted_by', x.noted_by, 'noted_at', x.noted_at)), '[]'::jsonb) from app.report_variances(r) x)) end,
    'can_explain_variances', app.can_edit_report(r) and app.has_perm(r.org_id, 'reports.submit', r.department_id));
end $$;

-- The month for the funder ---------------------------------------------------------------------------

-- A unit's money for one month, or for every month before it when p_before is true.
create function app.unit_money(p_org uuid, p_department uuid, p_month date, p_before boolean)
returns table (released bigint, confirmed bigint, given_back bigint, spent bigint, personal bigint, corrections bigint)
language sql stable security definer set search_path = '' as $$
  select
    (select coalesce(sum(p.amount_minor), 0)::bigint from public.payments p
      join public.requests r on r.id = p.request_id
      where r.org_id = p_org and r.department_id = p_department and p.status = 'recorded'
        and case when p_before then r.budget_month < p_month else r.budget_month = p_month end),
    (select coalesce(sum(p.amount_minor), 0)::bigint from public.payments p
      join public.requests r on r.id = p.request_id
      where r.org_id = p_org and r.department_id = p_department and p.status = 'recorded'
        and exists (select 1 from public.payment_confirmations c where c.payment_id = p.id)
        and case when p_before then r.budget_month < p_month else r.budget_month = p_month end),
    (select coalesce(sum(r.refund_minor), 0)::bigint from public.requests r
      where r.org_id = p_org and r.department_id = p_department and r.status = 'refunded'
        and case when p_before then r.budget_month < p_month else r.budget_month = p_month end),
    (select coalesce(sum(l.total_minor), 0)::bigint from public.expense_lines l
      join public.reports rp on rp.id = l.report_id join public.report_periods pe on pe.id = rp.period_id
      where rp.org_id = p_org and rp.department_id = p_department and l.funding = 'department'
        and app.expense_counts(l.status)
        and case when p_before then pe.month < p_month else pe.month = p_month end),
    (select coalesce(sum(l.total_minor), 0)::bigint from public.expense_lines l
      join public.reports rp on rp.id = l.report_id join public.report_periods pe on pe.id = rp.period_id
      where rp.org_id = p_org and rp.department_id = p_department and l.funding = 'personal'
        and app.expense_counts(l.status)
        and case when p_before then pe.month < p_month else pe.month = p_month end),
    (select coalesce(sum(a.amount_minor), 0)::bigint from public.report_adjustments a
      join public.reports rp on rp.id = a.report_id join public.report_periods pe on pe.id = rp.period_id
      where rp.org_id = p_org and rp.department_id = p_department and a.status = 'approved'
        and case when p_before then pe.month < p_month else pe.month = p_month end)
$$;

-- Everything the monthly report holds: money per unit, budget against actual, what changed, every expense.
create function public.get_month_report(p_org uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
        'department', d.name,
        'budget_minor', (select coalesce(sum(coalesce(r.approved_minor, r.total_minor)), 0) from public.requests r
          where r.org_id = p_org and r.department_id = d.id and r.budget_month = v_month and app.budget_agreed(r.status)),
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
        exists (select 1 from public.requests r where r.department_id = d.id and r.budget_month = v_month and r.status <> 'draft')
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
      where r.org_id = p_org and r.budget_month = v_month and r.status <> 'draft' and (
        r.status in ('rejected', 'cancelled') or r.refund_minor is not null or app.added_after_budget(r)
        or (app.budget_agreed(r.status) and r.approved_minor is not null and r.approved_minor <> r.total_minor)
        or exists (select 1 from public.request_events e where e.request_id = r.id and e.type in ('edited', 'reopened')))),
    'expenses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'date', l.expense_date, 'department', d.name, 'category', c.name, 'description', l.description,
        'seller', l.seller_name, 'total_minor', l.total_minor, 'funding', l.funding, 'status', l.status,
        'receipt_kind', l.receipt_kind, 'voucher_number', l.voucher_number, 'evidence', app.evidence_of(l.id),
        'no_receipt_reason', l.no_receipt_reason, 'by', app.member_name(l.entered_by),
        'request', (select q.number from public.requests q where q.id = l.request_id),
        'files', (select coalesce(jsonb_agg(jsonb_build_object('path', a.storage_path, 'name', a.file_name, 'mime', a.mime,
            'size', a.size) order by a.created_at), '[]'::jsonb)
          from public.attachments a where a.expense_line_id = l.id and a.removed_at is null and a.ready_at is not null)
      ) order by d.name, l.expense_date, l.created_at), '[]'::jsonb)
      from public.expense_lines l
      join public.reports rp on rp.id = l.report_id join public.report_periods pe on pe.id = rp.period_id
      join public.departments d on d.id = rp.department_id
      left join public.categories c on c.id = l.category_id
      where rp.org_id = p_org and pe.month = v_month and app.expense_counts(l.status)));
end $$;

create function public.log_month_report_export(p_org uuid, p_month date, p_files integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_perm(p_org, 'budgets.manage', false);
  if p_files not between 0 and 100000 then raise exception 'invalid_export' using errcode = '22023'; end if;
  perform app.write_audit(p_org, 'export.created', 'export', null, null,
    jsonb_build_object('kind', 'month_report', 'month', date_trunc('month', p_month)::date, 'files', p_files));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'explain_variance(uuid, text, text)', 'get_month_report(uuid, date)', 'log_month_report_export(uuid, date, integer)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'budget_agreed(text)', 'expense_counts(text)', 'budget_variances(uuid, uuid, date, uuid)',
    'report_variances(public.reports)', 'unit_money(uuid, uuid, date, boolean)'
  ] loop
    execute format('revoke execute on function app.%s from public, anon, authenticated', f);
  end loop;
end $$;
