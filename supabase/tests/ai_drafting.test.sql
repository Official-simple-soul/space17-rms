begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 5) n;
create function pg_temp.login(p_n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', 'aal2')::text, true);
end $$;
grant execute on function pg_temp.login(int) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated, service_role, anon;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (get_expense(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Africa/Lagos')::date $$;
grant execute on function pg_temp.v(text), pg_temp.lock(text), pg_temp.today() to authenticated, service_role, anon;

-- 1 admin, 2 head of Field, 3 finance, 4 staff in Field, 5 second finance
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select 'org', id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org'));
insert into memberships (org_id, user_id) select pg_temp.v('org'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 5) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org');
insert into departments (org_id, name, code, created_at) values (pg_temp.v('org'), 'Field', 'FLD', now() - interval '1 year');
insert into t select code, id::text from departments where org_id = pg_temp.v('org');
insert into categories (org_id, name) values (pg_temp.v('org'), 'Supplies');
insert into t select 'cat', id::text from categories where org_id = pg_temp.v('org');
insert into membership_roles (org_id, membership_id, role_id, department_id) values
  (pg_temp.v('org'), pg_temp.v('m1'), pg_temp.v('admin'), null), (pg_temp.v('org'), pg_temp.v('m2'), pg_temp.v('hod'), pg_temp.v('FLD')),
  (pg_temp.v('org'), pg_temp.v('m3'), pg_temp.v('finance'), null), (pg_temp.v('org'), pg_temp.v('m4'), pg_temp.v('staff'), null),
  (pg_temp.v('org'), pg_temp.v('m5'), pg_temp.v('finance'), null);
insert into department_members (org_id, department_id, membership_id)
  select pg_temp.v('org'), pg_temp.v('FLD'), pg_temp.v(m) from unnest(array['m2', 'm3', 'm4']) m;

create function pg_temp.spend(p_key text, p_user int, p_funding text) returns void language plpgsql as $$
begin
  perform pg_temp.login(p_user);
  insert into t select p_key, save_expense(pg_temp.v('org'), null, pg_temp.v('cat'), pg_temp.v('FLD'), null, pg_temp.today(),
    'Bus fare', 'Danfo driver', 'Wuse', null, p_funding, true, 'Drivers give no receipt',
    '[{"description":"Fare","quantity":1,"unit_price_minor":300000}]', null) ->> 'id';
  perform submit_expense(pg_temp.v(p_key), 1);
end $$;
grant execute on function pg_temp.spend(text, int, text) to authenticated;
set local role authenticated;

-- A purchase from a market seller with no receipt, in Field's report.
select pg_temp.spend('soap', 4, 'department');
select pg_temp.login(2);
select decide_expense(pg_temp.v('soap'), pg_temp.lock('soap'), 'accept', null);
insert into t select 'rep', get_expense(pg_temp.v('soap')) #>> '{report,id}';
select pg_temp.login(3);
select ok(not (get_expense(pg_temp.v('soap')) ->> 'can_issue_receipt')::boolean, 'not before the report reaches Finance');
select throws_ok($$ select issue_internal_receipt(pg_temp.v('soap'), pg_temp.lock('soap'), null) $$, '22023', 'cannot_issue', 'and refused');
select pg_temp.login(2);
select submit_report(pg_temp.v('rep'), (get_report(pg_temp.v('rep')) ->> 'lock_version')::int, true);

-- AI help starts off, and only people with the permission can use it.
select pg_temp.login(3);
select is((ai_settings(pg_temp.v('org')) ->> 'enabled')::boolean, false, 'AI is off until an admin turns it on');
select throws_ok($$ select start_receipt_draft(pg_temp.v('soap')) $$, '22023', 'ai_off', 'so nobody can use it');
select throws_ok($$ select set_ai(pg_temp.v('org'), true, 2) $$, '42501', 'not_allowed', 'Finance cannot turn it on');
select pg_temp.login(1);
select ok((ai_settings(pg_temp.v('org')) ->> 'can_manage')::boolean, 'the admin manages it');
select throws_ok($$ select set_ai(pg_temp.v('org'), true, 20000) $$, '22023', 'invalid_ai_limit', 'within a sensible limit');
select lives_ok($$ select set_ai(pg_temp.v('org'), true, 3) $$, 'the admin turns it on with a limit of three');
select pg_temp.login(4);
select ok(not (ai_settings(pg_temp.v('org')) ->> 'can_use')::boolean, 'staff do not get it');
select throws_ok($$ select start_receipt_draft(pg_temp.v('soap')) $$, '42501', 'not_allowed', 'and are refused');
select pg_temp.login(3);
select ok((ai_settings(pg_temp.v('org')) ->> 'can_use')::boolean, 'Finance can use it');
insert into t select 'u1', start_receipt_draft(pg_temp.v('soap')) ->> 'usage_id';
select is((start_receipt_draft(pg_temp.v('soap')) ->> 'seller'), 'Danfo driver', 'it reads the recorded expense');
select is(jsonb_array_length(start_receipt_draft(pg_temp.v('soap')) -> 'items'), 1, 'and its items');
select pg_temp.login(5);
select throws_ok($$ select finish_receipt_draft(pg_temp.v('u1'), true, 'm', 1, 1) $$, 'P0002', 'not_found', 'only the person who asked records the result');
select pg_temp.login(3);
select lives_ok($$ select finish_receipt_draft(pg_temp.v('u1'), false, 'm', 0, 0) $$, 'a failed attempt is recorded');
select throws_ok($$ select finish_receipt_draft(pg_temp.v('u1'), true, 'm', 1, 1) $$, 'P0002', 'not_found', 'once');
select is((ai_settings(pg_temp.v('org')) ->> 'used')::int, 2, 'failed attempts do not count against the limit');
select lives_ok($$ select start_receipt_draft(pg_temp.v('soap')) $$, 'so one more is allowed');
select throws_ok($$ select start_receipt_draft(pg_temp.v('soap')) $$, '22023', 'ai_quota', 'the monthly limit stops it');
select pg_temp.login(4);
select throws_ok($$ select set_ai(pg_temp.v('org'), false, 2) $$, '42501', 'not_allowed', 'staff cannot change it');
reset role;
select is((select count(*)::int from ai_usage where org_id = pg_temp.v('org')), 4, 'every use is logged');
select ok(exists (select 1 from role_permissions rp join roles r on r.id = rp.role_id
  where r.org_id = pg_temp.v('org') and r.system_key = 'admin' and rp.permission_key = 'ai.use'), 'admins have the permission');
select ok(not exists (select 1 from role_permissions rp join roles r on r.id = rp.role_id
  where r.org_id = pg_temp.v('org') and r.system_key in ('staff', 'hod') and rp.permission_key = 'ai.use'), 'staff and heads do not');

-- Spending totals follow who may see reports.
set local role authenticated;
select pg_temp.login(3);
select is((select sum(total_minor)::bigint from spending_summary(pg_temp.v('org'), 12)), 300000::bigint, 'Finance sees accepted spending');
select is((select department from spending_summary(pg_temp.v('org'), 12) limit 1), 'Field', 'by department');
select pg_temp.login(2);
select is((select count(*)::int from spending_summary(pg_temp.v('org'), 12)), 1, 'the head sees their department');
select pg_temp.login(4);
select is((select count(*)::int from spending_summary(pg_temp.v('org'), 12)), 0, 'staff see none');
select * from finish();
rollback;
