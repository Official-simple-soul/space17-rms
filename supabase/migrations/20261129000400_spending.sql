-- Spending at a glance: accepted expenses by month, department and category, for the departments a
-- person may see reports for. Totals only; the lines stay behind the usual pages.

create function public.spending_summary(p_org uuid, p_months integer default 12)
returns table (month date, department_id uuid, department text, category text, total_minor bigint, lines integer,
  without_receipt integer)
language plpgsql stable security definer set search_path = '' as $$
declare v_from date;
begin
  if app.membership_id(p_org) is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  v_from := (date_trunc('month', app.today(p_org)) - make_interval(months => least(greatest(coalesce(p_months, 12), 1), 24) - 1))::date;
  return query
  select date_trunc('month', e.expense_date)::date, d.id, d.name, coalesce(c.name, 'No category'),
    sum(e.total_minor)::bigint, count(*)::int, count(*) filter (where app.evidence_of(e.id) = 'missing')::int
  from public.expense_lines e
  join public.departments d on d.id = e.department_id
  left join public.categories c on c.id = e.category_id
  where e.org_id = p_org and e.status in ('accepted', 'locked') and e.expense_date >= v_from
    and (app.has_perm(p_org, 'reports.view') or app.has_perm(p_org, 'reports.review')
      or app.has_perm(p_org, 'reports.view', e.department_id))
  group by 1, 2, 3, 4
  order by 1, 3, 4;
end $$;

revoke execute on function public.spending_summary(uuid, integer) from public, anon, authenticated;
grant execute on function public.spending_summary(uuid, integer) to authenticated;
