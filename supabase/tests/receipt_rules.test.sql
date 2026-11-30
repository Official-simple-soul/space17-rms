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

-- Makes a draft for staff member 4 in Field with one item at this price, and a receipt of the given kind.
create function pg_temp.draft(p_key text, p_price bigint, p_no_receipt boolean, p_kind text default null, p_voucher int default null)
returns void language plpgsql as $$
begin
  perform pg_temp.login(4);
  insert into t select p_key, save_expense(pg_temp.v('org'), null, pg_temp.v('cat'), pg_temp.v('FLD'), null, pg_temp.today(),
    'Supplies', 'Market seller', null, null, 'department', p_no_receipt, case when p_no_receipt then 'Seller gives none' end,
    jsonb_build_array(jsonb_build_object('description', 'Item', 'quantity', 1, 'unit_price_minor', p_price)), null,
    p_kind, p_voucher) ->> 'id';
end $$;
-- Adds a checked receipt file the way the server does.
create function pg_temp.photo(p_key text) returns void language plpgsql as $$
declare v uuid;
begin
  v := (start_expense_file(pg_temp.v(p_key), 'vendor_receipt', 'r.jpg', 'image/jpeg', 100) ->> 'id')::uuid;
  reset role;
  perform finish_attachment(v, 100, md5(p_key));
  set local role authenticated;
end $$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- The amount rule: ₦20,000 and above needs a receipt; below it, a reason will do.
select pg_temp.draft('small', 1999999, true);
select is(submit_expense(pg_temp.v('small'), 1), 'submitted', 'below ₦20,000 a reason is enough');
select pg_temp.draft('big', 2000000, true);
select throws_ok($$ select submit_expense(pg_temp.v('big'), 1) $$, '22023', 'receipt_required_amount', 'from ₦20,000 a receipt is required');
select pg_temp.draft('none', 1000, true);
select lives_ok($$ select save_expense(pg_temp.v('org'), pg_temp.v('none'), pg_temp.v('cat'), pg_temp.v('FLD'), null, pg_temp.today(),
  'Supplies', 'Market seller', null, null, 'department', true, '', '[{"description":"Item","quantity":1,"unit_price_minor":1000}]', 1) $$, 'saved without a reason');
select throws_ok($$ select submit_expense(pg_temp.v('none'), 2) $$, '22023', 'reason_required', 'but a reason is always needed when there is no receipt');

-- Receipt type and voucher numbers.
select pg_temp.draft('kindless', 2500000, false);
select pg_temp.photo('kindless');
select throws_ok($$ select submit_expense(pg_temp.v('kindless'), 1) $$, '22023', 'receipt_kind_missing', 'the type of receipt is needed');
select pg_temp.draft('v101', 2500000, false, 'voucher');
select pg_temp.photo('v101');
select throws_ok($$ select submit_expense(pg_temp.v('v101'), 1) $$, '22023', 'voucher_missing', 'a voucher needs its number');
select pg_temp.draft('v1', 2500000, false, 'voucher', 101);
select pg_temp.photo('v1');
select is(submit_expense(pg_temp.v('v1'), 1), 'submitted', 'a numbered voucher goes through');
select is((get_expense(pg_temp.v('v1')) ->> 'voucher_number')::int, 101, 'and its number is kept');
select pg_temp.draft('again', 2500000, false, 'voucher', 101);
select pg_temp.photo('again');
select throws_ok($$ select submit_expense(pg_temp.v('again'), 1) $$, '22023', 'voucher_used', 'a voucher number is used once per department');
select pg_temp.draft('v4', 2500000, false, 'voucher', 104);
select pg_temp.photo('v4');
select is(submit_expense(pg_temp.v('v4'), 1), 'submitted', 'a later voucher goes through');
select pg_temp.draft('seller', 2500000, false, 'seller', 555);
select pg_temp.photo('seller');
select is(submit_expense(pg_temp.v('seller'), 1), 'submitted', 'a seller''s receipt goes through');
select ok(get_expense(pg_temp.v('seller')) -> 'voucher_number' = 'null'::jsonb, 'and carries no voucher number');

-- Gaps: 102 and 103 are missing between 101 and 104.
select pg_temp.login(2);
select decide_expense(pg_temp.v(k), pg_temp.lock(k), 'accept', null) from unnest(array['small', 'v1', 'v4', 'seller']) k;
insert into t select 'rep', get_expense(pg_temp.v('v1')) #>> '{report,id}';
select is(get_report(pg_temp.v('rep')) -> 'voucher_gaps', '[{"to": 103, "from": 102}]'::jsonb, 'the report shows the missing numbers');
select throws_ok($$ select submit_report(pg_temp.v('rep'), (get_report(pg_temp.v('rep')) ->> 'lock_version')::int, true) $$,
  '22023', 'voucher_gaps', 'and cannot be sent until they are explained');
select pg_temp.login(4);
select throws_ok($$ select explain_voucher_gap(pg_temp.v('rep'), 102, 103, 'Spoiled leaves') $$, 'P0002', 'not_found', 'staff cannot reach the report to explain gaps');
select pg_temp.login(2);
select throws_ok($$ select explain_voucher_gap(pg_temp.v('rep'), 102, 103, 'no') $$, '22023', 'reason_required', 'a reason is needed');
select throws_ok($$ select explain_voucher_gap(pg_temp.v('rep'), 99, 103, 'Spoiled leaves') $$, 'P0002', 'not_found', 'only real gaps');
select lives_ok($$ select explain_voucher_gap(pg_temp.v('rep'), 102, 103, 'Spoiled leaves, cancelled') $$, 'the head explains them');
select is(jsonb_array_length(get_report(pg_temp.v('rep')) -> 'voucher_gaps'), 0, 'no gaps are left');
select is(get_report(pg_temp.v('rep')) #>> '{explained_gaps,0,reason}', 'Spoiled leaves, cancelled', 'the reason is shown');
select lives_ok($$ select submit_report(pg_temp.v('rep'), (get_report(pg_temp.v('rep')) ->> 'lock_version')::int, true) $$, 'now it goes to Finance');
select pg_temp.login(3);
select is(get_report(pg_temp.v('rep')) #>> '{explained_gaps,0,reason}', 'Spoiled leaves, cancelled', 'Finance sees the reason');

-- Admins set the amount.
select throws_ok($$ select set_receipt_threshold(pg_temp.v('org'), 500000) $$, '42501', 'not_allowed', 'Finance cannot change the rule');
select pg_temp.login(1);
select lives_ok($$ select set_receipt_threshold(pg_temp.v('org'), 500000) $$, 'the admin can');
select is((get_expense(pg_temp.v('v1')) ->> 'receipt_required_from_minor')::bigint, 500000::bigint, 'and the new amount applies');
select * from finish();
rollback;
