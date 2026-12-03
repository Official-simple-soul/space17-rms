-- Push notifications: each phone or computer a person turns them on for, and a queue that sends every
-- in-app notification to those devices. Works like the email queue, and alongside it.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth text not null check (char_length(auth) between 8 and 100),
  label text check (char_length(label) <= 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_sent_at timestamptz
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table public.push_outbox (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null unique references public.notifications (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text check (char_length(last_error) <= 300),
  created_at timestamptz not null default now()
);
create index push_outbox_due_idx on public.push_outbox (next_attempt_at) where status = 'pending';

-- Only reached through the functions below.
alter table public.push_subscriptions enable row level security;
alter table public.push_outbox enable row level security;
revoke all on public.push_subscriptions, public.push_outbox from anon, authenticated;

-- Every notification goes to the person's devices, if they have turned push on anywhere.
create function app.queue_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.memberships m join public.push_subscriptions s on s.user_id = m.user_id
      where m.id = new.membership_id) then
    insert into public.push_outbox (notification_id) values (new.id);
  end if;
  return new;
end $$;
create trigger queue_push after insert on public.notifications for each row execute function app.queue_push();

-- This device, for the signed-in person. A device that changes hands moves to its new owner.
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_label text default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, label)
    values (v_user, p_endpoint, p_p256dh, p_auth, nullif(left(btrim(coalesce(p_label, '')), 60), ''))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    label = excluded.label, updated_at = now();
  -- Keep the ten most recent devices.
  delete from public.push_subscriptions where user_id = v_user and id not in (
    select id from public.push_subscriptions where user_id = v_user order by updated_at desc limit 10);
end $$;

create function public.remove_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid()
$$;

-- Server only. Takes a batch for two minutes; a crashed worker's batch becomes available again.
create function public.claim_pushes(p_limit integer default 50)
returns table (id uuid, attempt smallint, type text, payload jsonb, request_id uuid, expense_id uuid, report_id uuid,
  org_name text, org_slug text, devices jsonb)
language plpgsql security definer set search_path = '' as $$
begin
  -- Not worth sending: already read, old news, the person or organisation is no longer active, or no device left.
  update public.push_outbox o set status = 'skipped'
    from public.notifications n join public.memberships m on m.id = n.membership_id
    join public.organisations g on g.id = n.org_id
    where o.status = 'pending' and n.id = o.notification_id and o.next_attempt_at <= now()
      and (n.read_at is not null or o.created_at < now() - interval '1 day' or m.status <> 'active'
        or g.status = 'suspended' or not exists (select 1 from public.push_subscriptions s where s.user_id = m.user_id));
  return query
  with picked as materialized (
    select x.id from public.push_outbox x where x.status = 'pending' and x.next_attempt_at <= now()
    order by x.next_attempt_at limit least(greatest(p_limit, 1), 100) for update skip locked
  ), batch as (
    update public.push_outbox o set attempts = o.attempts + 1, next_attempt_at = now() + interval '2 minutes'
      from picked where o.id = picked.id
      returning o.*
  )
  select b.id, b.attempts, n.type, n.payload, n.request_id, n.expense_line_id, n.report_id, g.name, g.slug,
    (select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
      from public.push_subscriptions s where s.user_id = m.user_id)
  from batch b join public.notifications n on n.id = b.notification_id
  join public.memberships m on m.id = n.membership_id
  join public.organisations g on g.id = n.org_id;
end $$;

-- Devices the push service says no longer exist are forgotten. p_attempt is the claim being reported,
-- so a slow worker cannot overwrite a later one.
create function public.finish_push(p_id uuid, p_attempt smallint, p_ok boolean, p_error text default null,
  p_sent text[] default '{}', p_gone text[] default '{}') returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_subscriptions where endpoint = any (p_gone);
  update public.push_subscriptions set last_sent_at = now() where endpoint = any (p_sent);
  update public.push_outbox set
    status = case when p_ok then 'sent' when attempts >= 4 then 'failed' else 'pending' end,
    sent_at = case when p_ok then now() end,
    last_error = left(p_error, 300),
    next_attempt_at = now() + (array[1, 5, 15, 60])[least(attempts, 4)] * interval '1 minute'
  where id = p_id and status = 'pending' and attempts = p_attempt;
end $$;

-- A person's own device, for sending them a test. Server only.
create function public.push_device(p_user uuid, p_endpoint text)
returns table (endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select s.endpoint, s.p256dh, s.auth from public.push_subscriptions s where s.user_id = p_user and s.endpoint = p_endpoint
$$;

revoke execute on function app.queue_push() from public, anon, authenticated;
revoke execute on function public.save_push_subscription(text, text, text, text), public.remove_push_subscription(text),
  public.claim_pushes(integer), public.finish_push(uuid, smallint, boolean, text, text[], text[]),
  public.push_device(uuid, text) from public, anon, authenticated;
grant execute on function public.save_push_subscription(text, text, text, text), public.remove_push_subscription(text)
  to authenticated;
grant execute on function public.claim_pushes(integer), public.finish_push(uuid, smallint, boolean, text, text[], text[]),
  public.push_device(uuid, text) to service_role;
