-- Two-step verification is for organisation admins and finance: the people who manage the organisation
-- or move money. Staff, heads of department, approvers and auditors never need it.
-- Keep SENSITIVE_PERMISSIONS in src/lib/auth/mfa.ts the same as this list.

create function app.needs_mfa(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from app.current_grants(p_org) g
    join public.role_permissions rp on rp.role_id = g.role_id
    where g.membership_id = app.membership_id(p_org)
      and rp.permission_key in (
        'org.manage', 'members.manage', 'roles.manage', 'config.manage',
        'payments.record', 'payments.void', 'reports.review', 'receipts.issue', 'receipts.void',
        'periods.close')
  )
$$;

revoke execute on function app.needs_mfa(uuid) from public, anon;
grant execute on function app.needs_mfa(uuid) to authenticated;
