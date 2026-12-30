-- Bulk-added drafts that were bought together on one receipt can be joined into one expense with several items,
-- and an item joined by mistake can be taken back out. Only unsent drafts from the same upload qualify.

create function app.items_of(p_lines uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity,
      'unit_price_minor', i.unit_price_minor) order by array_position(p_lines, i.expense_line_id), i.position), '[]')
  from public.expense_items i where i.expense_line_id = any (p_lines)
$$;
revoke execute on function app.items_of(uuid[]) from public, anon, authenticated;

-- Replaces the items of a line with the given list, numbered from 1, and returns the new total.
create function app.put_items(p_line public.expense_lines, p_items jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_total bigint;
begin
  delete from public.expense_items where expense_line_id = p_line.id;
  insert into public.expense_items (org_id, expense_line_id, position, description, quantity, unit_price_minor)
  select p_line.org_id, p_line.id, i.n, i.description, i.quantity, i.unit_price_minor
  from rows from (jsonb_to_recordset(p_items) as (description text, quantity numeric, unit_price_minor bigint))
    with ordinality as i (description, quantity, unit_price_minor, n);
  select coalesce(sum(line_total_minor), 0) into v_total from public.expense_items where expense_line_id = p_line.id;
  return v_total;
end $$;
revoke execute on function app.put_items(public.expense_lines, jsonb) from public, anon, authenticated;

-- An unsent draft from a bulk upload, entered by the caller.
create function app.lock_import_draft(p_id uuid) returns public.expense_lines
language plpgsql security definer set search_path = '' as $$
declare v public.expense_lines;
begin
  select * into v from public.expense_lines where id = p_id for update;
  if v.id is null or v.entered_by is distinct from app.membership_id(v.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v.status <> 'draft' or v.submitted_at is not null or v.import_batch is null then
    raise exception 'expense_locked' using errcode = '22023';
  end if;
  return v;
end $$;
revoke execute on function app.lock_import_draft(uuid) from public, anon, authenticated;

create function app.has_receipt(p_line uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.attachments a where a.expense_line_id = p_line and a.kind = 'vendor_receipt'
    and a.ready_at is not null and a.removed_at is null)
$$;
revoke execute on function app.has_receipt(uuid) from public, anon, authenticated;

-- Moves the items of p_sources into p_target, which keeps its receipt and details, and deletes the sources.
-- Returns the storage paths of any half-finished uploads on the deleted drafts, for the server to remove.
create function public.join_expenses(p_target uuid, p_sources uuid[]) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v public.expense_lines; s public.expense_lines; v_id uuid; v_ids uuid[]; v_items jsonb; v_paths text[];
begin
  v_ids := array(select distinct x from unnest(p_sources) x where x is not null order by x);
  if cardinality(v_ids) = 0 or p_target = any (v_ids) then raise exception 'invalid_join' using errcode = '22023'; end if;
  v := app.lock_import_draft(p_target);
  if not app.has_receipt(p_target) then raise exception 'receipt_missing' using errcode = '22023'; end if;
  foreach v_id in array v_ids loop
    s := app.lock_import_draft(v_id);
    if s.org_id <> v.org_id or s.import_batch <> v.import_batch then raise exception 'not_found' using errcode = 'P0002'; end if;
    if app.has_receipt(v_id) then raise exception 'already_has_receipt' using errcode = '22023'; end if;
  end loop;
  -- Keep the order the person ticked them in.
  v_ids := array(select x from unnest(p_sources) with ordinality u (x, n) where x = any (v_ids)
    group by x order by min(n));
  v_items := app.items_of(array[p_target] || v_ids);
  if jsonb_array_length(v_items) > 50 then raise exception 'too_many_items' using errcode = '22023'; end if;
  select coalesce(array_agg(storage_path), '{}') into v_paths from public.attachments where expense_line_id = any (v_ids);
  delete from public.expense_lines where id = any (v_ids);
  update public.expense_lines set total_minor = app.put_items(v, v_items), lock_version = lock_version + 1
    where id = p_target;
  perform app.write_audit(v.org_id, 'expense.joined', 'expense', p_target, null,
    jsonb_build_object('joined', cardinality(v_ids)));
  return v_paths;
end $$;

-- Takes one item out of a joined draft and makes it a draft of its own, with the same details and no receipt.
create function public.split_expense_item(p_line uuid, p_position integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.expense_lines; v_items jsonb; v_item jsonb; v_new public.expense_lines;
begin
  v := app.lock_import_draft(p_line);
  v_items := app.items_of(array[p_line]);
  if jsonb_array_length(v_items) < 2 then raise exception 'last_item' using errcode = '22023'; end if;
  if p_position is null or p_position not between 1 and jsonb_array_length(v_items) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_item := v_items -> (p_position - 1);
  insert into public.expense_lines (org_id, entered_by, department_id, category_id, expense_date, description,
      seller_name, seller_location, seller_phone, funding, paid_by_membership_id, receipt_kind, import_batch)
    values (v.org_id, v.entered_by, v.department_id, v.category_id, v.expense_date,
      left(coalesce(nullif(btrim(v_item ->> 'description'), ''), v.description), 200), v.seller_name,
      v.seller_location, v.seller_phone, v.funding, v.paid_by_membership_id, v.receipt_kind, v.import_batch)
    returning * into v_new;
  update public.expense_lines set total_minor = app.put_items(v_new, jsonb_build_array(v_item)) where id = v_new.id;
  update public.expense_lines set total_minor = app.put_items(v, v_items - (p_position - 1)),
      lock_version = lock_version + 1
    where id = p_line;
  perform app.write_audit(v.org_id, 'expense.split', 'expense', v_new.id, null, jsonb_build_object('from', p_line));
  return v_new.id;
end $$;

-- Rows from one upload are listed in the sheet's order.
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
    -- Rows keep the sheet's order on the checklist.
    update public.expense_lines set import_batch = v_batch, created_at = clock_timestamp() where id = v_id;
  end loop;
  perform app.write_audit(p_org, 'expense.imported', 'expense', null, null,
    jsonb_build_object('batch', v_batch, 'rows', jsonb_array_length(p_rows)));
  return v_batch;
end $function$;

-- The upload's checklist also shows each expense's items.
drop function public.import_batch(uuid, uuid);
create function public.import_batch(p_org uuid, p_batch uuid)
returns table (
  id uuid, description text, expense_date date, seller text, category text, department text, total_minor bigint,
  funding text, no_receipt boolean, no_receipt_reason text, status text, lock_version integer, receipts integer,
  items jsonb
)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org);
begin
  if v_me is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  return query
  select e.id, e.description, e.expense_date, e.seller_name, c.name, d.name, e.total_minor, e.funding, e.no_receipt,
    e.no_receipt_reason, e.status, e.lock_version,
    (select count(*)::int from public.attachments a where a.expense_line_id = e.id and a.kind = 'vendor_receipt'
      and a.ready_at is not null and a.removed_at is null),
    (select coalesce(jsonb_agg(jsonb_build_object('position', i.position, 'description', i.description,
        'total_minor', i.line_total_minor) order by i.position), '[]')
      from public.expense_items i where i.expense_line_id = e.id)
  from public.expense_lines e
  left join public.categories c on c.id = e.category_id
  left join public.departments d on d.id = e.department_id
  where e.org_id = p_org and e.entered_by = v_me and e.import_batch = p_batch
  order by e.expense_date nulls last, e.created_at, e.id;
end $$;

do $$
declare f text;
begin
  foreach f in array array['import_batch(uuid, uuid)', 'join_expenses(uuid, uuid[])',
    'split_expense_item(uuid, integer)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
