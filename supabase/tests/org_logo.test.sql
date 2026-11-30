begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 3) n;
create function pg_temp.login(p_n int, p_aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', p_aal)::text, true);
end $$;
grant execute on function pg_temp.login(int, text) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.logo(p_org text, p_file text) returns text language sql as $$
  select 'org-logos/' || pg_temp.v(p_org) || '/' || p_file || '.png' $$;
grant execute on function pg_temp.v(text), pg_temp.logo(text, text) to authenticated;

-- 1 admin of A, 2 staff of A, 3 admin of B
insert into organisations (name, slug) values ('Org A', 'org-a'), ('Org B', 'org-b');
insert into t select slug, id::text from organisations;
select app.seed_roles(pg_temp.v('org-a')); select app.seed_roles(pg_temp.v('org-b'));
insert into memberships (org_id, user_id) values
  (pg_temp.v('org-a'), '00000000-0000-0000-0000-000000000001'), (pg_temp.v('org-a'), '00000000-0000-0000-0000-000000000002'),
  (pg_temp.v('org-b'), '00000000-0000-0000-0000-000000000003');
insert into membership_roles (org_id, membership_id, role_id, department_id)
select m.org_id, m.id, r.id, null from memberships m join roles r on r.org_id = m.org_id
where r.system_key = case when m.user_id::text like '%2' then 'staff' else 'admin' end
on conflict do nothing;

set local role authenticated;
select pg_temp.login(1);
select is(set_org_logo(pg_temp.v('org-a'), pg_temp.logo('org-a', '11111111-1111-1111-1111-111111111111')), null,
  'an admin sets the first logo');
select is((select logo_path from my_organisations() where slug = 'org-a'),
  pg_temp.logo('org-a', '11111111-1111-1111-1111-111111111111'), 'members see the logo in their organisation list');
select is(set_org_logo(pg_temp.v('org-a'), pg_temp.logo('org-a', '22222222-2222-2222-2222-222222222222')),
  pg_temp.logo('org-a', '11111111-1111-1111-1111-111111111111'), 'replacing it returns the old file to delete');
select throws_ok($$ select set_org_logo(pg_temp.v('org-a'), pg_temp.logo('org-b', '33333333-3333-3333-3333-333333333333')) $$,
  '22023', 'invalid_path', 'a logo must sit in the organisation''s own folder');
select throws_ok($$ select set_org_logo(pg_temp.v('org-a'), 'attachments/../x.png') $$,
  '22023', 'invalid_path', 'other paths are refused');
select throws_ok($$ select set_org_logo(pg_temp.v('org-b'), null) $$, '42501', null, 'not another organisation''s logo');

select pg_temp.login(1, 'aal1');
select throws_ok($$ select set_org_logo(pg_temp.v('org-a'), null) $$, '42501', null, 'needs two-step verification');

select pg_temp.login(2);
select throws_ok($$ select set_org_logo(pg_temp.v('org-a'), null) $$, '42501', null, 'staff can''t change it');
select is((select logo_path from organisations where slug = 'org-a'),
  pg_temp.logo('org-a', '22222222-2222-2222-2222-222222222222'), 'staff can read it');

select pg_temp.login(3);
select is((select count(*)::int from organisations where slug = 'org-a'), 0, 'other organisations see nothing');

select pg_temp.login(1);
select is(set_org_logo(pg_temp.v('org-a'), null), pg_temp.logo('org-a', '22222222-2222-2222-2222-222222222222'),
  'removing it returns the file to delete');
select is((select logo_path from organisations where slug = 'org-a'), null, 'the logo is gone');

reset role;
select is((select count(*)::int from public.audit_logs where org_id = pg_temp.v('org-a') and action like 'organisation.logo%'), 3, 'every change is audited');

select * from finish();
rollback;
