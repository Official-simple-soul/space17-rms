-- AI help with the wording of a Cash Purchase Receipt. It only suggests the description: the seller, amounts
-- and date always come from the expense, and a person reads the suggestion before issuing anything.
-- Off until an admin turns it on; each organisation has a monthly limit and every use is logged.

insert into public.permissions (key, description, allowed_scopes) values
  ('ai.use', 'Use AI to draft receipt wording', '{org}');

alter table public.organisations
  add column ai_enabled boolean not null default false,
  add column ai_monthly_limit integer not null default 200 check (ai_monthly_limit between 0 and 10000);

create table public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id),
  membership_id uuid not null,
  feature text not null check (feature in ('receipt_description')),
  expense_line_id uuid,
  status text not null default 'started' check (status in ('started', 'done', 'failed')),
  model text,
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (org_id, membership_id) references public.memberships (org_id, id),
  foreign key (org_id, expense_line_id) references public.expense_lines (org_id, id)
);
create index ai_usage_org_idx on public.ai_usage (org_id, created_at);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;

-- Admins and Finance get it in new organisations and in existing ones.
alter function app.seed_roles(uuid) rename to seed_roles_before_ai;
create function app.seed_roles(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.seed_roles_before_ai(p_org);
  insert into public.role_permissions (org_id, role_id, permission_key, scope)
  select p_org, r.id, 'ai.use', 'org' from public.roles r
  where r.org_id = p_org and r.system_key in ('admin', 'finance');
end $$;

insert into public.role_permissions (org_id, role_id, permission_key, scope)
select r.org_id, r.id, 'ai.use', 'org' from public.roles r
where r.system_key in ('admin', 'finance') and r.archived_at is null
on conflict do nothing;

create function app.ai_used(p_org uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.ai_usage u join public.organisations o on o.id = u.org_id
  where u.org_id = p_org and u.status <> 'failed'
    and u.created_at >= (date_trunc('month', now() at time zone o.timezone) at time zone o.timezone)
$$;

-- What the page needs to know: whether the switch is on, and whether this person may use it.
create function public.ai_settings(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.organisations;
begin
  if app.membership_id(p_org) is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into o from public.organisations where id = p_org;
  return jsonb_build_object('enabled', o.ai_enabled, 'limit', o.ai_monthly_limit, 'used', app.ai_used(p_org),
    'can_use', o.ai_enabled and app.has_perm(p_org, 'ai.use'), 'can_manage', app.has_perm(p_org, 'org.manage'));
end $$;

create function public.set_ai(p_org uuid, p_enabled boolean, p_limit integer) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.organisations;
begin
  perform app.require_perm(p_org, 'org.manage');
  if p_enabled is null or p_limit is null or p_limit not between 0 and 10000 then
    raise exception 'invalid_ai_limit' using errcode = '22023';
  end if;
  select * into o from public.organisations where id = p_org for update;
  update public.organisations set ai_enabled = p_enabled, ai_monthly_limit = p_limit where id = p_org;
  perform app.write_audit(p_org, 'ai.settings_changed', 'organisation', p_org,
    jsonb_build_object('enabled', o.ai_enabled, 'limit', o.ai_monthly_limit),
    jsonb_build_object('enabled', p_enabled, 'limit', p_limit));
end $$;

-- Checks everything, records the use against the month's limit and returns only what the draft may read.
create function public.start_receipt_draft(p_line uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.expense_lines; o public.organisations; v_usage uuid;
begin
  select * into e from public.expense_lines where id = p_line;
  if e.id is null or app.membership_id(e.org_id) is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform app.require_perm(e.org_id, 'ai.use');
  select * into o from public.organisations where id = e.org_id for update;
  if not o.ai_enabled then raise exception 'ai_off' using errcode = '22023'; end if;
  if not app.can_issue_receipt(e) then raise exception 'cannot_issue' using errcode = '22023'; end if;
  if app.ai_used(e.org_id) >= o.ai_monthly_limit then raise exception 'ai_quota' using errcode = '22023'; end if;
  insert into public.ai_usage (org_id, membership_id, feature, expense_line_id)
  values (e.org_id, app.membership_id(e.org_id), 'receipt_description', e.id) returning id into v_usage;
  return jsonb_build_object(
    'usage_id', v_usage,
    'description', e.description,
    'seller', e.seller_name,
    'location', e.seller_location,
    'date', e.expense_date,
    'total_minor', e.total_minor,
    'currency', o.currency,
    'no_receipt_reason', e.no_receipt_reason,
    'category', (select c.name from public.categories c where c.id = e.category_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity,
      'unit_price_minor', i.unit_price_minor) order by i.position) from public.expense_items i
      where i.expense_line_id = e.id), '[]'),
    'files', coalesce((select jsonb_agg(jsonb_build_object('path', a.storage_path, 'mime', a.mime, 'kind', a.kind)
      order by a.created_at) from (select * from public.attachments a where a.expense_line_id = e.id
        and a.ready_at is not null and a.removed_at is null and a.size <= 5242880
        and a.mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
      order by a.created_at limit 4) a), '[]'));
end $$;

create function public.finish_receipt_draft(p_usage uuid, p_ok boolean, p_model text, p_input integer, p_output integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare u public.ai_usage;
begin
  select * into u from public.ai_usage where id = p_usage for update;
  if u.id is null or u.membership_id is distinct from app.membership_id(u.org_id) or u.status <> 'started' then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  update public.ai_usage set status = case when p_ok then 'done' else 'failed' end, model = left(p_model, 60),
    input_tokens = greatest(p_input, 0), output_tokens = greatest(p_output, 0), finished_at = now()
    where id = p_usage;
end $$;

revoke execute on all functions in schema app from public, anon;
do $$
declare f text;
begin
  foreach f in array array['ai_settings(uuid)', 'set_ai(uuid, boolean, integer)', 'start_receipt_draft(uuid)',
    'finish_receipt_draft(uuid, boolean, text, integer, integer)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
