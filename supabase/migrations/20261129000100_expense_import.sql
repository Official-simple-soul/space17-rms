-- Adding many expenses at once from a filled-in spreadsheet. Each row becomes a draft owned by the
-- person who uploaded it, so the usual checks still run when they send it to their head.

alter table public.expense_lines add column import_batch uuid;
create index expense_lines_import_idx on public.expense_lines (entered_by, import_batch) where import_batch is not null;

-- p_rows: [{category, department, date, description, seller, phone, funding, no_receipt, reason, amount_minor}]
-- All rows are saved or none are.
create function public.import_expenses(p_org uuid, p_rows jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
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
        'unit_price_minor', (r ->> 'amount_minor')::bigint)), null) ->> 'id')::uuid;
    update public.expense_lines set import_batch = v_batch where id = v_id;
  end loop;
  perform app.write_audit(p_org, 'expense.imported', 'expense', null, null,
    jsonb_build_object('batch', v_batch, 'rows', jsonb_array_length(p_rows)));
  return v_batch;
end $$;

-- The uploader's own expenses from one upload, with what each still needs.
create function public.import_batch(p_org uuid, p_batch uuid)
returns table (
  id uuid, description text, expense_date date, seller text, category text, department text, total_minor bigint,
  funding text, no_receipt boolean, no_receipt_reason text, status text, lock_version integer, receipts integer
)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org);
begin
  if v_me is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  return query
  select e.id, e.description, e.expense_date, e.seller_name, c.name, d.name, e.total_minor, e.funding, e.no_receipt,
    e.no_receipt_reason, e.status, e.lock_version,
    (select count(*)::int from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt'
      and a.ready_at is not null and a.removed_at is null)
  from public.expense_lines e
  left join public.categories c on c.id = e.category_id
  left join public.departments d on d.id = e.department_id
  where e.org_id = p_org and e.entered_by = v_me and e.import_batch = p_batch
  order by e.expense_date nulls last, e.created_at, e.id;
end $$;

do $$
declare f text;
begin
  foreach f in array array['import_expenses(uuid, jsonb)', 'import_batch(uuid, uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
