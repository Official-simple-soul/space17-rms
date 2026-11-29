begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 3) n;
create function pg_temp.login(p_n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', 'aal2')::text, true);
end $$;
grant execute on function pg_temp.login(int) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Africa/Lagos')::date $$;
create function pg_temp.row(p_cat text, p_dept text, p_desc text, p_no_receipt boolean, p_amount bigint default 150000,
  p_funding text default 'department') returns jsonb language sql as $$
  select jsonb_build_object('category', pg_temp.v(p_cat), 'department', pg_temp.v(p_dept), 'date', pg_temp.today(),
    'description', p_desc, 'seller', 'Mama Nkechi', 'phone', '', 'funding', p_funding, 'no_receipt', p_no_receipt,
    'reason', case when p_no_receipt then 'Market seller gives no receipts' else '' end, 'amount_minor', p_amount) $$;
grant execute on function pg_temp.v(text), pg_temp.today(), pg_temp.row(text, text, text, boolean, bigint, text) to authenticated;

-- 1 head of Kitchen, 2 kitchen staff, 3 staff elsewhere
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select 'org', id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org'));
insert into memberships (org_id, user_id) select pg_temp.v('org'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 3) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org');
insert into departments (org_id, name, code) values (pg_temp.v('org'), 'Kitchen', 'KIT'), (pg_temp.v('org'), 'Field', 'FLD');
insert into t select code, id::text from departments where org_id = pg_temp.v('org');
insert into categories (org_id, name) values (pg_temp.v('org'), 'Food');
insert into t select 'food', id::text from categories where org_id = pg_temp.v('org');
insert into membership_roles (org_id, membership_id, role_id, department_id) values
  (pg_temp.v('org'), pg_temp.v('m1'), pg_temp.v('hod'), pg_temp.v('KIT')),
  (pg_temp.v('org'), pg_temp.v('m2'), pg_temp.v('staff'), null), (pg_temp.v('org'), pg_temp.v('m3'), pg_temp.v('staff'), null);
insert into department_members (org_id, department_id, membership_id) values
  (pg_temp.v('org'), pg_temp.v('KIT'), pg_temp.v('m1')), (pg_temp.v('org'), pg_temp.v('KIT'), pg_temp.v('m2')),
  (pg_temp.v('org'), pg_temp.v('FLD'), pg_temp.v('m3'));
set local role authenticated;

select pg_temp.login(2);
select throws_ok($$ select import_expenses(pg_temp.v('org'), '[]') $$, '22023', 'invalid_import', 'an empty upload adds nothing');
select throws_ok($$ select import_expenses(pg_temp.v('org'), (select jsonb_agg(pg_temp.row('food', 'KIT', 'Rice', true))
  from generate_series(1, 201))) $$, '22023', 'invalid_import', 'at most 200 rows');
select throws_ok($$ select import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Rice', true, 0))) $$,
  '22023', 'invalid_import', 'every row needs an amount');
select throws_ok($$ select import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Rice', true, 100, 'gift'))) $$,
  '22023', 'invalid_import', 'and a known way it was paid');
select throws_ok($$ select import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Rice', true),
  pg_temp.row('food', 'FLD', 'Fuel', true))) $$, '22023', 'department_missing', 'only into their own departments');
reset role;
select is((select count(*)::int from expense_lines where org_id = pg_temp.v('org')), 0, 'a failed upload saves no rows');
set local role authenticated;

insert into t select 'batch', import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Rice', false),
  pg_temp.row('food', 'KIT', 'Pepper', true, 50000, 'personal')))::text;
select is((select string_agg(description || ':' || status || ':' || receipts, ',' order by description)
  from import_batch(pg_temp.v('org'), pg_temp.v('batch'))), 'Pepper:draft:0,Rice:draft:0', 'each row becomes a draft');
select is((select string_agg(funding || ':' || total_minor, ',' order by description)
  from import_batch(pg_temp.v('org'), pg_temp.v('batch'))), 'personal:50000,department:150000', 'with its amount and money');
reset role;
select ok((select bool_and(e.entered_by = pg_temp.v('m2')) from expense_lines e where e.import_batch = pg_temp.v('batch')),
  'owned by the person who uploaded it');
set local role authenticated;
select throws_ok($$ select submit_expense(b.id, b.lock_version) from import_batch(pg_temp.v('org'), pg_temp.v('batch')) b
  where b.description = 'Rice' $$, '22023', 'receipt_required', 'a row marked with a receipt waits for the photo');
select is((select submit_expense(b.id, b.lock_version) from import_batch(pg_temp.v('org'), pg_temp.v('batch')) b
  where b.description = 'Pepper'), 'submitted', 'a row with a reason for no receipt can be sent');

select pg_temp.login(3);
select is((select count(*)::int from import_batch(pg_temp.v('org'), pg_temp.v('batch'))), 0, 'nobody else sees the upload');
select pg_temp.login(1);
select is((select count(*)::int from import_batch(pg_temp.v('org'), pg_temp.v('batch'))), 0, 'not even the head');
select * from finish();
rollback;
