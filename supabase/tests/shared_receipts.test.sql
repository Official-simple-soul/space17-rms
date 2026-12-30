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
    'reason', case when p_no_receipt then 'Market seller gives no receipts' else '' end, 'amount_minor', p_amount, 'receipt_kind', case when not p_no_receipt then 'seller' end) $$;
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

create function pg_temp.line(p_batch text, p_desc text) returns uuid language sql as $$
  select b.id from import_batch(pg_temp.v('org'), pg_temp.v(p_batch)) b where b.description = p_desc $$;
create function pg_temp.receipt(p_line uuid) returns void language sql as $$
  insert into attachments (org_id, expense_line_id, kind, storage_path, file_name, mime, size, uploaded_by, ready_at)
  select org_id, id, 'vendor_receipt', org_id || '/expenses/' || id || '/' || gen_random_uuid(), 'r.jpg', 'image/jpeg', 10,
    entered_by, now() from expense_lines where id = p_line $$;
grant execute on function pg_temp.line(text, text) to authenticated;
set local role authenticated;

select pg_temp.login(2);
insert into t select 'batch', import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Rice', false, 65000),
  pg_temp.row('food', 'KIT', 'Beans', false, 30000), pg_temp.row('food', 'KIT', 'Oil', false, 18000),
  pg_temp.row('food', 'KIT', 'Salt', false, 2500)))::text;
insert into t select 'other', import_expenses(pg_temp.v('org'), jsonb_build_array(pg_temp.row('food', 'KIT', 'Fuel', false)))::text;
insert into t select 'rice', pg_temp.line('batch', 'Rice')::text;
select is((select string_agg(description, ',') from import_batch(pg_temp.v('org'), pg_temp.v('batch'))),
  'Rice,Beans,Oil,Salt', 'rows are listed in the sheet''s order');

select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.line('batch', 'Beans')]) $$,
  '22023', 'receipt_missing', 'the expense must have the receipt first');
reset role;
select pg_temp.receipt(pg_temp.v('rice'));
set local role authenticated;
select throws_ok($$ select join_expenses(pg_temp.v('rice'), '{}') $$, '22023', 'invalid_join', 'something must be chosen');
select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.v('rice')]) $$, '22023', 'invalid_join',
  'not the expense itself');
select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.line('other', 'Fuel')]) $$, 'P0002', 'not_found',
  'only rows from the same upload');
reset role;
select pg_temp.receipt(pg_temp.line('batch', 'Salt'));
set local role authenticated;
select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.line('batch', 'Salt')]) $$, '22023',
  'already_has_receipt', 'not a row with its own receipt');

reset role;
insert into t select 'oil', id::text from expense_lines where description = 'Oil';
set local role authenticated;
select pg_temp.login(3);
select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.v('oil')]) $$, 'P0002', 'not_found',
  'nobody can join someone else''s drafts');
select throws_ok($$ select split_expense_item(pg_temp.v('rice'), 1) $$, 'P0002', 'not_found', 'or take them apart');
delete from t where k = 'oil';

select pg_temp.login(2);
select lives_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.line('batch', 'Oil'), pg_temp.line('batch', 'Beans')]) $$,
  'rows bought together join the expense with the receipt');
select is((select string_agg(description, ',' order by description) from import_batch(pg_temp.v('org'), pg_temp.v('batch'))),
  'Rice,Salt', 'the joined rows are gone from the list');
select is((select total_minor from import_batch(pg_temp.v('org'), pg_temp.v('batch')) where id = pg_temp.v('rice')),
  113000::bigint, 'the total adds up');
select is((select string_agg(i ->> 'description', ',' order by (i ->> 'position')::int)
  from import_batch(pg_temp.v('org'), pg_temp.v('batch')) b, jsonb_array_elements(b.items) i where b.id = pg_temp.v('rice')),
  'Rice,Oil,Beans', 'its items keep the order they were ticked in');
select is((select receipts from import_batch(pg_temp.v('org'), pg_temp.v('batch')) where id = pg_temp.v('rice')), 1,
  'and share its one receipt');

select throws_ok($$ select split_expense_item(pg_temp.v('rice'), 4) $$, 'P0002', 'not_found', 'only an item it has');
insert into t select 'oil', split_expense_item(pg_temp.v('rice'), 2)::text;
select is((select description || ':' || total_minor || ':' || receipts from import_batch(pg_temp.v('org'), pg_temp.v('batch'))
  where id = pg_temp.v('oil')), 'Oil:18000:0', 'an item taken out is its own draft again, without a receipt');
select is((select total_minor from import_batch(pg_temp.v('org'), pg_temp.v('batch')) where id = pg_temp.v('rice')),
  95000::bigint, 'and leaves the rest');
select is((select string_agg((i ->> 'position') || (i ->> 'description'), ',' order by (i ->> 'position')::int)
  from import_batch(pg_temp.v('org'), pg_temp.v('batch')) b, jsonb_array_elements(b.items) i where b.id = pg_temp.v('rice')),
  '1Rice,2Beans', 'numbered again');
select throws_ok($$ select split_expense_item(pg_temp.v('oil'), 1) $$, '22023', 'last_item', 'the last item stays');

select is((select submit_expense(b.id, b.lock_version) from import_batch(pg_temp.v('org'), pg_temp.v('batch')) b where b.id = pg_temp.v('rice')), 'submitted',
  'the joined expense is sent with its one receipt');
select throws_ok($$ select join_expenses(pg_temp.v('rice'), array[pg_temp.v('oil')]) $$, '22023', 'expense_locked',
  'nothing joins a sent expense');
select throws_ok($$ select split_expense_item(pg_temp.v('rice'), 2) $$, '22023', 'expense_locked', 'or leaves it');

insert into t select 'big', import_expenses(pg_temp.v('org'), (select jsonb_agg(pg_temp.row('food', 'KIT', 'Item ' || n, false, 100)
  order by n) from generate_series(1, 51) n))::text;
reset role;
select pg_temp.receipt(pg_temp.line('big', 'Item 1'));
set local role authenticated;
select throws_ok($$ select join_expenses(pg_temp.line('big', 'Item 1'), array(select b.id from import_batch(pg_temp.v('org'),
  pg_temp.v('big')) b where b.description <> 'Item 1')) $$, '22023', 'too_many_items', 'one expense holds up to 50 items');
select lives_ok($$ select join_expenses(pg_temp.line('big', 'Item 1'), array(select b.id from import_batch(pg_temp.v('org'),
  pg_temp.v('big')) b where b.description not in ('Item 1', 'Item 51'))) $$, 'exactly 50 is fine');

select * from finish();
rollback;
