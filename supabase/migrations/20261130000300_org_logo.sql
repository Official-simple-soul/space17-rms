-- An organisation's own logo, shown in the app and on report PDFs so people know where they are.
-- The file sits in the private attachments bucket; the app serves it only to members.

-- The column has existed since the start, unused until now.
alter table public.organisations add constraint organisations_logo_path_check
  check (logo_path ~ '^org-logos/[0-9a-f-]{36}/[0-9a-f-]{36}\.png$');
grant select (logo_path) on public.organisations to authenticated;

-- Sets or clears the logo. Returns the previous file so the server can delete it.
create function public.set_org_logo(p_org uuid, p_path text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  perform app.require_perm(p_org, 'org.manage');
  if p_path is not null and p_path !~ ('^org-logos/' || p_org::text || '/[0-9a-f-]{36}\.png$') then
    raise exception 'invalid_path' using errcode = '22023';
  end if;
  select logo_path into v_old from public.organisations where id = p_org for update;
  update public.organisations set logo_path = p_path where id = p_org;
  perform app.write_audit(p_org, case when p_path is null then 'organisation.logo_removed'
    else 'organisation.logo_changed' end, 'organisation', p_org);
  return v_old;
end $$;

drop function public.my_organisations();
create function public.my_organisations()
returns table (id uuid, name text, slug text, status text, membership_status text, logo_path text)
language sql stable security definer set search_path = '' as $$
  select o.id, o.name, o.slug, o.status, m.status, o.logo_path
  from public.memberships m join public.organisations o on o.id = m.org_id
  where m.user_id = (select auth.uid()) and m.status <> 'left'
  order by o.name
$$;

do $$
declare f text;
begin
  foreach f in array array['set_org_logo(uuid, text)', 'my_organisations()'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
