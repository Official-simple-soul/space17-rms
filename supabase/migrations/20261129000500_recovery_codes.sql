-- One-time recovery codes for two-step verification, so a lost phone doesn't lock someone out.
-- Only hashes are stored. A code is shown once, works once, and attempts are rate-limited.

create table app.recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);

create table app.recovery_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  ok boolean not null,
  at timestamptz not null default now()
);
create index recovery_attempts_user_idx on app.recovery_attempts (user_id, at);

revoke all on app.recovery_codes, app.recovery_attempts from public, anon, authenticated;

/** Codes are typed with or without dashes, in any case. */
create function app.recovery_hash(p_code text) returns text
language sql immutable set search_path = '' as $$
  select app.hash_token(upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')))
$$;

-- Replaces any earlier codes. Needs a fully verified session.
create function public.create_recovery_codes(p_codes text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  if not app.is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if cardinality(p_codes) <> 10 or exists (select 1 from unnest(p_codes) c
    where upper(regexp_replace(c, '[^0-9A-Za-z]', '', 'g')) !~ '^[0-9A-Z]{10}$') then
    raise exception 'invalid_codes' using errcode = '22023';
  end if;
  delete from app.recovery_codes where user_id = auth.uid();
  insert into app.recovery_codes (user_id, code_hash) select auth.uid(), app.recovery_hash(c) from unnest(p_codes) c;
  perform app.write_audit(null, 'mfa.recovery_codes_created', 'user', auth.uid());
end $$;

create function public.recovery_codes_left() returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::int from app.recovery_codes where user_id = auth.uid() and used_at is null
$$;

-- Checks a code for someone signed in with their password but without their authenticator.
-- On success all their codes are spent; the server then removes the authenticator so they set it up again.
create function public.use_recovery_code(p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  if (select count(*) from app.recovery_attempts where user_id = auth.uid() and not ok
    and at > now() - interval '15 minutes') >= 5 then
    raise exception 'too_many_attempts' using errcode = '42501';
  end if;
  select id into v_id from app.recovery_codes
  where user_id = auth.uid() and used_at is null and code_hash = app.recovery_hash(p_code) for update;
  insert into app.recovery_attempts (user_id, ok) values (auth.uid(), v_id is not null);
  if v_id is null then return false; end if;
  update app.recovery_codes set used_at = now() where user_id = auth.uid() and used_at is null;
  perform app.write_audit(null, 'mfa.recovery_code_used', 'user', auth.uid());
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array['create_recovery_codes(text[])', 'recovery_codes_left()', 'use_recovery_code(text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke execute on all functions in schema app from public, anon;
