-- Some units are not budgeted for: their requests are personal ones, such as those the children
-- make directly. Such a unit is left out of the monthly budget (the budget page, what is sent and
-- the download), but its money and expenses still show in the monthly report, never flagged.

alter table public.departments add column in_budget boolean not null default true;

-- An admin chooses whether a unit is part of the monthly budget. Null keeps what it is.
drop function public.save_department(uuid, uuid, text, text, uuid);
create function public.save_department(p_org uuid, p_id uuid, p_name text, p_code text, p_parent uuid,
  p_in_budget boolean default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := p_id; v_before jsonb; v_in_budget boolean;
begin
  perform app.require_perm(p_org, 'org.manage');
  perform app.lock_org(p_org);
  if p_parent is not null and not exists (
    select 1 from public.departments where org_id = p_org and id = p_parent and archived_at is null) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_id is null then
    insert into public.departments (org_id, name, code, parent_id, in_budget)
    values (p_org, btrim(p_name), upper(btrim(p_code)), p_parent, coalesce(p_in_budget, true)) returning id into v_id;
  else
    if p_parent is not null and exists (
      with recursive chain as (
        select id, parent_id from public.departments where org_id = p_org and id = p_parent
        union
        select d.id, d.parent_id from public.departments d join chain c on d.id = c.parent_id
      ) select 1 from chain where id = p_id
    ) then
      raise exception 'department_cycle' using errcode = '22023';
    end if;
    select jsonb_build_object('name', name, 'code', code, 'parent_id', parent_id, 'in_budget', in_budget) into v_before
      from public.departments where org_id = p_org and id = p_id and archived_at is null;
    if v_before is null then raise exception 'not_found' using errcode = 'P0002'; end if;
    update public.departments set name = btrim(p_name), code = upper(btrim(p_code)), parent_id = p_parent,
      in_budget = coalesce(p_in_budget, in_budget)
      where org_id = p_org and id = p_id;
  end if;
  select in_budget into v_in_budget from public.departments where id = v_id;
  perform app.write_audit(p_org, case when p_id is null then 'department.created' else 'department.updated' end,
    'department', v_id, v_before,
    jsonb_build_object('name', btrim(p_name), 'code', upper(btrim(p_code)), 'parent_id', p_parent,
      'in_budget', v_in_budget));
  return v_id;
end $$;
revoke execute on function public.save_department(uuid, uuid, text, text, uuid, boolean) from public, anon;
grant execute on function public.save_department(uuid, uuid, text, text, uuid, boolean) to authenticated;

create or replace function app.unit_in_budget(p_department uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select in_budget from public.departments where id = p_department), true)
$$;
revoke execute on function app.unit_in_budget(uuid) from public, anon;

-- The units a person can send a budget for are marked here.
create or replace function public.request_options(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org); v_this date := app.this_month(p_org);
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'departments', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'in_budget', d.in_budget,
        'approvers', (select coalesce(jsonb_agg(app.member_name(x) order by app.member_name(x)), '[]'::jsonb)
          from unnest(app.first_responders(array(select app.department_approvers(p_org, d.id, v_me)),
            p_org, 'requests.approve', d.id)) x)
      ) order by d.name), '[]'::jsonb)
      from public.department_members dm join public.departments d on d.id = dm.department_id and d.archived_at is null
      where dm.org_id = p_org and dm.membership_id = v_me),
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.name), '[]'::jsonb)
      from public.categories c where c.org_id = p_org and c.archived_at is null),
    'budget', jsonb_build_object(
      'default_month', app.default_budget_month(p_org),
      'months', (select jsonb_agg(jsonb_build_object('month', m, 'sent', app.budget_sent(p_org, m)) order by m)
        from (select (v_this + make_interval(months => n))::date as m from generate_series(0, 2) n) x)));
end $$;

-- A request of a unit outside the budget is never "added after the budget was sent".
create or replace function app.added_after_budget(r public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.unit_in_budget(r.department_id) and app.budget_sent(r.org_id, r.budget_month) and not exists (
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
  where r.org_id = p_org and r.budget_month = p_month and r.status <> 'draft' and coalesce(d.in_budget, true)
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
  where r.org_id = p_org and r.budget_month = v_month and app.budget_open(r.status) and coalesce(d.in_budget, true);
  if jsonb_array_length(v_items) = 0 then raise exception 'budget_empty' using errcode = '22023'; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.budget_sends where org_id = p_org and month = v_month;
  insert into public.budget_sends (org_id, month, version, sent_by, note, total_minor, items)
    values (p_org, v_month, v_version, v_me, nullif(btrim(coalesce(p_note, '')), ''), v_total, v_items);
  perform app.write_audit(p_org, 'budget.sent', 'budget', null, null,
    jsonb_build_object('month', v_month, 'version', v_version, 'items', jsonb_array_length(v_items), 'total_minor', v_total));
  return jsonb_build_object('version', v_version, 'count', jsonb_array_length(v_items), 'total_minor', v_total);
end $$;

-- Outside the budget: nothing budgeted, and spending is never flagged.
create or replace function app.budget_variances(p_org uuid, p_department uuid, p_month date, p_report uuid)
returns table (category_key text, category text, budgeted bigint, spent bigint, flagged boolean,
  note text, noted_by text, noted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with x as (
    select
      app.unit_in_budget(p_department) as in_budget,
      (select coalesce(sum(coalesce(r.approved_minor, r.total_minor)), 0)::bigint from public.requests r
        where r.org_id = p_org and r.department_id = p_department and r.budget_month = p_month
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

-- The report says which units are outside the budget, and shows no budget for them.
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
