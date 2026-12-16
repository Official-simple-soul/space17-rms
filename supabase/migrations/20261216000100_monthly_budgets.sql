-- Monthly budgets. Every request belongs to a budget month. Finance (or whoever holds budgets.manage)
-- downloads a month's budget, sends it to the funder, and marks it as sent. Each send keeps a copy of
-- what was in it, so anything asked for later shows as "added after the budget was sent".

-- Settings ---------------------------------------------------------------------------------------

alter table public.organisations
  add column budget_due_day smallint not null default 20 check (budget_due_day between 1 and 28),
  add column variance_pct smallint not null default 10 check (variance_pct between 1 and 100);
grant select (budget_due_day, variance_pct) on public.organisations to authenticated;

create function public.set_budget_settings(p_org uuid, p_due_day smallint, p_variance smallint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_before jsonb;
begin
  perform app.require_perm(p_org, 'org.manage');
  if p_due_day not between 1 and 28 or p_variance not between 1 and 100 then
    raise exception 'invalid_settings' using errcode = '22023';
  end if;
  select jsonb_build_object('due_day', budget_due_day, 'variance_pct', variance_pct) into v_before
    from public.organisations where id = p_org for update;
  update public.organisations set budget_due_day = p_due_day, variance_pct = p_variance where id = p_org;
  perform app.write_audit(p_org, 'organisation.budget_settings', 'organisation', p_org, v_before,
    jsonb_build_object('due_day', p_due_day, 'variance_pct', p_variance));
end $$;

-- Permission ---------------------------------------------------------------------------------------

insert into public.permissions (key, description, allowed_scopes)
  values ('budgets.manage', 'Prepare and send monthly budgets', '{org}');

insert into public.role_permissions (org_id, role_id, permission_key, scope)
select r.org_id, r.id, 'budgets.manage', 'org' from public.roles r
where r.system_key in ('admin', 'finance') and r.archived_at is null
on conflict do nothing;

create or replace function app.seed_roles(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.seed_roles_before_ai(p_org);
  insert into public.role_permissions (org_id, role_id, permission_key, scope)
  select p_org, r.id, 'budgets.manage', 'org' from public.roles r
  where r.org_id = p_org and r.system_key in ('admin', 'finance');
end $$;

-- Budget month on requests ---------------------------------------------------------------------

alter table public.requests add column budget_month date not null default date_trunc('month', current_date)::date
  check (budget_month = date_trunc('month', budget_month)::date);
update public.requests r set budget_month = date_trunc('month', coalesce(r.submitted_at, r.created_at) at time zone o.timezone)::date
  from public.organisations o where o.id = r.org_id;
create index requests_budget_month_idx on public.requests (org_id, budget_month);

create table public.budget_sends (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  month date not null check (month = date_trunc('month', month)::date),
  version integer not null check (version > 0),
  sent_by uuid not null,
  sent_at timestamptz not null default now(),
  note text check (char_length(note) <= 500),
  total_minor bigint not null,
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  unique (org_id, month, version),
  foreign key (org_id, sent_by) references public.memberships (org_id, id)
);
alter table public.budget_sends enable row level security;
revoke all on public.budget_sends from public, anon, authenticated;

create function app.this_month(p_org uuid) returns date
language sql stable security definer set search_path = '' as $$
  select date_trunc('month', app.today(p_org))::date
$$;

create function app.budget_sent(p_org uuid, p_month date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.budget_sends where org_id = p_org and month = p_month)
$$;

-- This month, until its budget has gone; then next month.
create function app.default_budget_month(p_org uuid) returns date
language sql stable security definer set search_path = '' as $$
  select case when app.budget_sent(p_org, app.this_month(p_org))
    then (app.this_month(p_org) + interval '1 month')::date else app.this_month(p_org) end
$$;

create function app.added_after_budget(r public.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.budget_sent(r.org_id, r.budget_month) and not exists (
    select 1 from public.budget_sends s where s.org_id = r.org_id and s.month = r.budget_month
      and s.items @> jsonb_build_array(jsonb_build_object('id', r.id)))
$$;

-- Saving: an optional month. Left out, a new request takes the default and an existing one keeps its own.
drop function public.save_request(uuid, uuid, uuid, uuid, text, text, date, text, jsonb, integer, text);
create function public.save_request(p_org uuid, p_id uuid, p_department uuid, p_category uuid, p_title text,
  p_purpose text, p_needed_by date, p_supplier text, p_items jsonb, p_lock integer, p_provision text default null,
  p_budget_month date default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org); v public.requests; v_id uuid := p_id; v_total numeric;
  v_month date; v_this date := app.this_month(p_org);
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_department is not null and not app.in_my_department(p_org, p_department) then
    raise exception 'department_unavailable' using errcode = '22023';
  end if;
  if p_category is not null and not exists (select 1 from public.categories
    where org_id = p_org and id = p_category and archived_at is null) then
    raise exception 'category_unavailable' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  if p_budget_month <> date_trunc('month', p_budget_month)::date then
    raise exception 'invalid_budget_month' using errcode = '22023';
  end if;

  if p_id is null then
    v_month := coalesce(p_budget_month, app.default_budget_month(p_org));
    if v_month not between v_this and (v_this + interval '2 months')::date then
      raise exception 'invalid_budget_month' using errcode = '22023';
    end if;
    insert into public.requests (org_id, requester_id, budget_month) values (p_org, v_me, v_month) returning id into v_id;
  else
    v := app.lock_own_request(p_id, p_lock);
    if v.org_id <> p_org or v.status not in ('draft', 'returned') then
      raise exception 'request_locked' using errcode = '22023';
    end if;
    v_month := coalesce(p_budget_month, v.budget_month);
    if v_month <> v.budget_month and v_month not between v_this and (v_this + interval '2 months')::date then
      raise exception 'invalid_budget_month' using errcode = '22023';
    end if;
    delete from public.request_items where request_id = p_id;
  end if;
  insert into public.request_items (org_id, request_id, position, description, quantity, unit_price_minor)
  select p_org, v_id, i.n, btrim(coalesce(i.description, '')), coalesce(i.quantity, 0), coalesce(i.unit_price_minor, 0)
  from rows from (jsonb_to_recordset(p_items) as (description text, quantity numeric, unit_price_minor bigint))
    with ordinality as i (description, quantity, unit_price_minor, n);
  select coalesce(sum(line_total_minor), 0) into v_total from public.request_items where request_id = v_id;
  if v_total > 900000000000000 then raise exception 'invalid_items' using errcode = '22023'; end if;
  update public.requests set category_id = p_category, department_id = p_department,
    title = btrim(coalesce(p_title, '')), purpose = btrim(coalesce(p_purpose, '')), needed_by = p_needed_by,
    preferred_supplier = left(btrim(coalesce(p_supplier, '')), 120), total_minor = v_total::bigint, approved_minor = null,
    provision = case when p_provision in ('money', 'provide') then p_provision end,
    budget_month = v_month,
    lock_version = case when p_id is null then 1 else lock_version + 1 end
    where id = v_id returning * into v;
  return jsonb_build_object('id', v_id, 'version', v.lock_version);
end $$;

create or replace function public.import_requests(p_org uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := app.membership_id(p_org); v_batch uuid := gen_random_uuid(); r jsonb; v_saved jsonb; d record;
  v_count integer;
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'invalid_import' using errcode = '22023';
  end if;
  perform set_config('app.quiet_notify', 'on', true);
  for r in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) is distinct from 'object' or coalesce(r ->> 'provision', '') not in ('money', 'provide')
      or coalesce(r ->> 'unit_price_minor', '') !~ '^[0-9]{1,12}$'
      or coalesce(r ->> 'quantity', '') !~ '^[0-9]{1,6}(\.[0-9]{1,3})?$'
      or (r ->> 'department') is null
      or coalesce(r ->> 'needed_by', '') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
      or coalesce(r ->> 'budget_month', '') !~ '^([0-9]{4}-[0-9]{2}-01)?$' then
      raise exception 'invalid_import' using errcode = '22023';
    end if;
    v_saved := public.save_request(p_org, null, (r ->> 'department')::uuid, nullif(r ->> 'category', '')::uuid,
      left(r ->> 'title', 120), left(r ->> 'purpose', 2000), nullif(r ->> 'needed_by', '')::date,
      left(coalesce(r ->> 'supplier', ''), 120),
      jsonb_build_array(jsonb_build_object('description', left(r ->> 'title', 200),
        'quantity', (r ->> 'quantity')::numeric, 'unit_price_minor', (r ->> 'unit_price_minor')::bigint)),
      null, r ->> 'provision', nullif(r ->> 'budget_month', '')::date);
    update public.requests set import_batch = v_batch where id = (v_saved ->> 'id')::uuid;
    perform public.submit_request((v_saved ->> 'id')::uuid, (v_saved ->> 'version')::integer);
  end loop;
  perform set_config('app.quiet_notify', 'off', true);
  for d in select department_id, count(*)::integer as n from public.requests
    where org_id = p_org and requester_id = v_me and import_batch = v_batch group by department_id loop
    perform app.notify(p_org, array(select app.department_approvers(p_org, d.department_id, v_me)), 'requests_imported', null,
      jsonb_build_object('requester', app.member_name(v_me), 'count', d.n,
        'title', d.n || case when d.n = 1 then ' request' else ' requests' end));
  end loop;
  select count(*) into v_count from public.requests where requester_id = v_me and import_batch = v_batch;
  perform app.write_audit(p_org, 'request.imported', 'request', null, null,
    jsonb_build_object('batch', v_batch, 'rows', v_count));
  return jsonb_build_object('batch', v_batch, 'count', v_count);
end $$;

create or replace function public.request_options(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org); v_this date := app.this_month(p_org);
begin
  if not app.has_perm(p_org, 'requests.create', null, v_me) then raise exception 'not_allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'departments', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name,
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

create or replace function public.get_request(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.requests; v_me uuid; t public.threads; v_base jsonb;
begin
  v := app.get_visible_request(p_id);
  v_me := app.membership_id(v.org_id);
  select * into t from public.threads where request_id = p_id and kind = 'request';
  v_base := app.request_detail(p_id);
  return v_base || jsonb_build_object(
    'chat', jsonb_build_object(
      'status', coalesce(t.status, 'answered'),
      'messages', case when t.id is null then '[]'::jsonb else app.thread_json(t.id, v.department_id, v.requester_id) end),
    'can_message', v_me is not null and v.status <> 'draft',
    'can_ask', v_me is not null and v_me <> v.requester_id and v.status not in ('draft', 'cancelled', 'rejected', 'closed'),
    'reminder', app.reminder_state(v),
    'refund', case when v.refund_minor is not null then jsonb_build_object('amount_minor', v.refund_minor,
      'paid_on', v.refund_paid_on, 'reference', v.refund_reference) end,
    'can_change', v_me = v.requester_id and v.status = 'pending',
    'can_reopen', app.is_request_approver(v) and v.provision = 'money' and v.status in ('part_paid', 'paid'),
    'can_refund', v_me = v.requester_id and app.can_refund(v),
    'can_decide_refund', app.is_request_approver(v) and v.status = 'refund_requested',
    'can_mark_refund', v_me = v.requester_id and v.status = 'refund_approved',
    'can_confirm_refund', v.status = 'refund_made' and v_me is distinct from v.requester_id
      and (app.is_request_approver(v) or app.has_perm(v.org_id, 'payments.record')),
    'budget_month', v.budget_month,
    'added_after_budget', v.status <> 'draft' and app.added_after_budget(v));
end $$;

-- Reading and sending a month's budget -----------------------------------------------------------

-- Items that make up a month's budget: everything asked for that month, apart from drafts.
create function app.budget_items(p_org uuid, p_month date) returns jsonb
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
  where r.org_id = p_org and r.budget_month = p_month and r.status <> 'draft'
$$;

-- With no month given, the one being prepared: this month until its budget has gone, then next month.
create function public.get_budget(p_org uuid, p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_this date := app.this_month(p_org); v_month date; o public.organisations;
begin
  perform app.require_perm(p_org, 'budgets.manage', false);
  v_month := coalesce(date_trunc('month', p_month)::date, app.default_budget_month(p_org));
  select * into o from public.organisations where id = p_org;
  return jsonb_build_object(
    'month', v_month,
    'months', (select jsonb_agg(jsonb_build_object('month', m, 'sent', app.budget_sent(p_org, m)) order by m)
      from (select (v_this + make_interval(months => n))::date as m from generate_series(-1, 2) n) x),
    'can_send', v_month between (v_this - interval '1 month')::date and (v_this + interval '2 months')::date,
    'due_date', (v_month - interval '1 month')::date + (o.budget_due_day - 1),
    'currency', o.currency,
    'sends', (select coalesce(jsonb_agg(jsonb_build_object('version', s.version, 'sent_at', s.sent_at,
        'by', app.member_name(s.sent_by), 'note', s.note, 'total_minor', s.total_minor,
        'count', jsonb_array_length(s.items)) order by s.version), '[]'::jsonb)
      from public.budget_sends s where s.org_id = p_org and s.month = v_month),
    'items', app.budget_items(p_org, v_month));
end $$;

-- Requests still in the budget: approved ones at what was approved, and those still being decided.
create function app.budget_open(p_status text) returns boolean
language sql immutable set search_path = '' as $$
  select p_status not in ('draft', 'rejected', 'cancelled')
$$;

create function public.send_budget(p_org uuid, p_month date, p_note text default null) returns jsonb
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
  where r.org_id = p_org and r.budget_month = v_month and app.budget_open(r.status);
  if jsonb_array_length(v_items) = 0 then raise exception 'budget_empty' using errcode = '22023'; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.budget_sends where org_id = p_org and month = v_month;
  insert into public.budget_sends (org_id, month, version, sent_by, note, total_minor, items)
    values (p_org, v_month, v_version, v_me, nullif(btrim(coalesce(p_note, '')), ''), v_total, v_items);
  perform app.write_audit(p_org, 'budget.sent', 'budget', null, null,
    jsonb_build_object('month', v_month, 'version', v_version, 'items', jsonb_array_length(v_items), 'total_minor', v_total));
  return jsonb_build_object('version', v_version, 'count', jsonb_array_length(v_items), 'total_minor', v_total);
end $$;

create function public.log_budget_export(p_org uuid, p_month date, p_rows integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_perm(p_org, 'budgets.manage', false);
  if p_rows not between 0 and 100000 then raise exception 'invalid_export' using errcode = '22023'; end if;
  perform app.write_audit(p_org, 'export.created', 'export', null, null,
    jsonb_build_object('kind', 'budget', 'month', date_trunc('month', p_month)::date, 'rows', p_rows));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'set_budget_settings(uuid, smallint, smallint)',
    'save_request(uuid, uuid, uuid, uuid, text, text, date, text, jsonb, integer, text, date)',
    'get_budget(uuid, date)', 'send_budget(uuid, date, text)', 'log_budget_export(uuid, date, integer)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'this_month(uuid)', 'budget_sent(uuid, date)', 'default_budget_month(uuid)', 'added_after_budget(public.requests)',
    'budget_items(uuid, date)', 'budget_open(text)'
  ] loop
    execute format('revoke execute on function app.%s from public, anon, authenticated', f);
  end loop;
end $$;
