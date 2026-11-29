-- Downloads are built on the server from the same lists people can already see.
-- Each one is recorded so an admin can tell who took data out, and what.

create function public.log_export(p_org uuid, p_kind text, p_rows integer, p_filters jsonb default '{}') returns void
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := app.membership_id(p_org);
begin
  if v_me is null or not exists (
    select 1 from public.membership_roles mr
    join public.roles r on r.id = mr.role_id and r.archived_at is null
    join public.role_permissions rp on rp.role_id = r.id and rp.permission_key = 'exports.create'
    where mr.org_id = p_org and mr.membership_id = v_me and mr.valid_from <= now()
      and (mr.valid_until is null or mr.valid_until > now())
  ) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_kind not in ('expenses', 'payments', 'report_xlsx', 'report_pdf') or p_rows not between 0 and 100000
    or jsonb_typeof(p_filters) is distinct from 'object' or pg_column_size(p_filters) > 4000 then
    raise exception 'invalid_export' using errcode = '22023';
  end if;
  perform app.write_audit(p_org, 'export.created', 'export', null, null,
    jsonb_build_object('kind', p_kind, 'rows', p_rows, 'filters', p_filters));
end $$;

revoke execute on function public.log_export(uuid, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.log_export(uuid, text, integer, jsonb) to authenticated;
