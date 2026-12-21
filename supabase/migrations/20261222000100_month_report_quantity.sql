-- The monthly financial report lists each expense's quantity, as the reporting template does.
-- An expense with one item shows that item's quantity; one with several items shows none.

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
          where r.org_id = p_org and r.department_id = d.id and r.budget_month = v_month and app.budget_agreed(r.status) and d.in_budget),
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
      where r.org_id = p_org and r.budget_month = v_month and r.status <> 'draft' and (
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
