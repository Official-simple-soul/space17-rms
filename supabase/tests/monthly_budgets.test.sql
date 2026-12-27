begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 5) n;
create function pg_temp.login(p_n int, p_aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', p_aal)::text, true);
end $$;
grant execute on function pg_temp.login(int, text) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (get_request(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.month(n int) returns date language sql as $$
  select (date_trunc('month', app.today(pg_temp.v('org-a'))) + make_interval(months => n))::date $$;
grant execute on function pg_temp.v(text), pg_temp.lock(text), pg_temp.month(int) to authenticated;
grant usage on schema app to authenticated;
grant execute on function app.today(uuid) to authenticated;

-- 1 admin, 2 approver for Field, 3 finance, 4 staff in Field, 5 auditor
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select slug, id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org-a'));
insert into memberships (org_id, user_id)
  select pg_temp.v('org-a'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 5) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org-a');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org-a');
insert into departments (org_id, name, code) values (pg_temp.v('org-a'), 'Field', 'FLD');
insert into t select code, id::text from departments where org_id = pg_temp.v('org-a');
insert into membership_roles (org_id, membership_id, role_id)
  select pg_temp.v('org-a'), pg_temp.v(m), pg_temp.v(r)
  from (values ('m1', 'admin'), ('m3', 'finance'), ('m4', 'staff'), ('m5', 'auditor')) x (m, r);
insert into membership_roles (org_id, membership_id, role_id, department_id)
  values (pg_temp.v('org-a'), pg_temp.v('m2'), pg_temp.v('approver'), pg_temp.v('FLD'));
insert into department_members (org_id, department_id, membership_id)
  values (pg_temp.v('org-a'), pg_temp.v('FLD'), pg_temp.v('m4'));

-- Only a budget upload marks a request as a budget item; tests mark them directly.
create function pg_temp.mark_budget(p_key text) returns void language sql security definer as $$
  update public.requests set in_budget = true where id = (select v::uuid from pg_temp.t where k = p_key) $$;
create function pg_temp.make(p_key text, p_month date default null, p_price bigint default 100000,
  p_budget boolean default true) returns void
language plpgsql as $$
begin
  perform pg_temp.login(4);
  insert into t select p_key, save_request(pg_temp.v('org-a'), null, pg_temp.v('FLD'), null, 'Fuel ' || p_key, 'Field trips', null, '',
    jsonb_build_array(jsonb_build_object('description', 'Fuel ' || p_key, 'quantity', 2, 'unit_price_minor', p_price)), null,
    'money', p_month) ->> 'id';
  if p_budget then perform pg_temp.mark_budget(p_key); end if;
  perform submit_request(pg_temp.v(p_key), 1);
end $$;
create function pg_temp.decide(p_key text, p_action text) returns void language plpgsql as $$
begin
  perform pg_temp.login(2);
  perform decide_request((get_request(pg_temp.v(p_key)) ->> 'active_step')::uuid, pg_temp.lock(p_key), p_action,
    case when p_action = 'approve' then null else 'Not this month' end);
end $$;
create function pg_temp.budget(p_month date) returns jsonb language sql as $$ select get_budget(pg_temp.v('org-a'), p_month) $$;
create function pg_temp.item(p_month date, p_key text) returns jsonb language sql as $$
  select e from jsonb_array_elements(pg_temp.budget(p_month) -> 'items') e where e ->> 'id' = pg_temp.v(p_key)::text $$;
grant execute on function pg_temp.make(text, date, bigint, boolean), pg_temp.mark_budget(text), pg_temp.decide(text, text), pg_temp.budget(date),
  pg_temp.item(date, text) to authenticated;

set local role authenticated;

-- Who may see and send budgets.
select pg_temp.login(4);
select throws_ok($$ select pg_temp.budget(null) $$, '42501', 'not_allowed', 'staff cannot open the budget');
select pg_temp.login(2);
select throws_ok($$ select pg_temp.budget(null) $$, '42501', 'not_allowed', 'nor can an approver');
select pg_temp.login(5);
select throws_ok($$ select pg_temp.budget(null) $$, '42501', 'not_allowed', 'nor an auditor');
select pg_temp.login(3, 'aal1');
select lives_ok($$ select pg_temp.budget(null) $$, 'finance can, without a second step');
select pg_temp.login(1);
select is((pg_temp.budget(null) ->> 'month')::date, pg_temp.month(0), 'with nothing sent, the budget being prepared is this month');
select is(jsonb_array_length(pg_temp.budget(null) -> 'months'), 4, 'last month to two months ahead are offered');

-- The month a request belongs to.
select pg_temp.login(4);
select is((request_options(pg_temp.v('org-a')) -> 'budget' ->> 'default_month')::date, pg_temp.month(0),
  'a new request goes in this month by default');
select pg_temp.make('a');
select pg_temp.make('b', null, 50000);
select pg_temp.make('urgent', null, 70000, false);
select is((get_request(pg_temp.v('urgent')) ->> 'in_budget')::boolean, false, 'a request from the form is an ordinary request');
select is((get_request(pg_temp.v('a')) ->> 'in_budget')::boolean, true, 'and a budget item says so');
select is((get_request(pg_temp.v('a')) ->> 'budget_month')::date, pg_temp.month(0), 'and is saved there');
select pg_temp.make('next', pg_temp.month(1));
select is((get_request(pg_temp.v('next')) ->> 'budget_month')::date, pg_temp.month(1), 'next month can be chosen');
select throws_ok($$ select pg_temp.make('far', pg_temp.month(3)) $$, '22023', 'invalid_budget_month', 'but not further ahead');
select throws_ok($$ select pg_temp.make('past', pg_temp.month(-1)) $$, '22023', 'invalid_budget_month', 'or a past month');
select throws_ok($$ select pg_temp.make('mid', pg_temp.month(1) + 4) $$, '22023', 'invalid_budget_month', 'or a day that is not the 1st');
select is((get_request(pg_temp.v('a')) ->> 'added_after_budget')::boolean, false, 'nothing is late before a budget is sent');

-- Reading the month.
select pg_temp.decide('a', 'approve');
select pg_temp.login(3);
select is(jsonb_array_length(pg_temp.budget(pg_temp.month(0)) -> 'items'), 2, 'the month lists its budget items, not ordinary requests');
select is(pg_temp.item(pg_temp.month(0), 'urgent'), null, 'an ordinary request in the same month is left out');
select is(pg_temp.item(pg_temp.month(0), 'a') ->> 'status', 'approved', 'with each item''s status');
select is((pg_temp.item(pg_temp.month(0), 'a') -> 'lines' -> 0 ->> 'quantity')::numeric, 2::numeric, 'and its lines');
select is(pg_temp.item(pg_temp.month(0), 'a') ->> 'department', 'Field', 'and unit');
select throws_ok($$ select send_budget(pg_temp.v('org-a'), pg_temp.month(2)) $$, '22023', 'budget_empty',
  'an empty month cannot be sent');
select throws_ok($$ select send_budget(pg_temp.v('org-a'), pg_temp.month(3)) $$, '22023', 'invalid_budget_month',
  'nor a month too far ahead');

-- Sending.
select pg_temp.login(4);
select throws_ok($$ select send_budget(pg_temp.v('org-a'), pg_temp.month(0)) $$, '42501', 'not_allowed', 'staff cannot send');
select pg_temp.login(3, 'aal1');
select is(send_budget(pg_temp.v('org-a'), pg_temp.month(0), 'Emailed to the funder'),
  jsonb_build_object('version', 1, 'count', 2, 'total_minor', 300000), 'finance marks it as sent, with the total');
select is(pg_temp.budget(pg_temp.month(0)) -> 'sends' -> 0 ->> 'note', 'Emailed to the funder', 'the note is kept');
select ok((pg_temp.budget(null) -> 'months' -> 1 ->> 'sent')::boolean, 'the month shows as sent');
select is((pg_temp.budget(null) ->> 'month')::date, pg_temp.month(1), 'and next month is now the one being prepared');

-- After sending.
select pg_temp.login(4);
select is((request_options(pg_temp.v('org-a')) -> 'budget' ->> 'default_month')::date, pg_temp.month(1),
  'new requests now default to next month');
select pg_temp.make('late', pg_temp.month(0));
select ok((get_request(pg_temp.v('late')) ->> 'added_after_budget')::boolean, 'one added to the sent month is marked');
select is((get_request(pg_temp.v('a')) ->> 'added_after_budget')::boolean, false, 'those that were sent are not');
select pg_temp.make('urgent-late', pg_temp.month(0), 100000, false);
select is((get_request(pg_temp.v('urgent-late')) ->> 'added_after_budget')::boolean, false,
  'an ordinary request after sending is not a late budget item');
select pg_temp.login(3);
select ok((pg_temp.item(pg_temp.month(0), 'late') ->> 'added_after_budget')::boolean, 'the budget marks it too');

-- Taken out, then sent again.
select pg_temp.decide('b', 'reject');
select pg_temp.login(3);
select is(pg_temp.item(pg_temp.month(0), 'b') ->> 'status', 'rejected', 'a rejected item still shows in the month');
select is(send_budget(pg_temp.v('org-a'), pg_temp.month(0)) - 'total_minor',
  jsonb_build_object('version', 2, 'count', 2), 'a second send is a new version, without the rejected item');
select is((pg_temp.item(pg_temp.month(0), 'late') ->> 'added_after_budget')::boolean, false, 'and what it held is no longer late');
select is(jsonb_array_length(pg_temp.budget(pg_temp.month(0)) -> 'sends'), 2, 'both sends are kept');

-- Upload into a chosen month.
select pg_temp.login(4);
select is(import_requests(pg_temp.v('org-a'), jsonb_build_array(jsonb_build_object('title', 'Chairs', 'purpose', 'Hall',
  'department', pg_temp.v('FLD'), 'category', '', 'provision', 'money', 'quantity', '3', 'unit_price_minor', '1000',
  'needed_by', '', 'supplier', '', 'budget_month', pg_temp.month(2))), null, true) ->> 'count', '1', 'a budget upload is sent');
select is(import_requests(pg_temp.v('org-a'), jsonb_build_array(jsonb_build_object('title', 'Tables', 'purpose', 'Hall',
  'department', pg_temp.v('FLD'), 'category', '', 'provision', 'money', 'quantity', '1', 'unit_price_minor', '1000',
  'needed_by', '', 'supplier', '', 'budget_month', pg_temp.month(2)))) ->> 'count', '1', 'and an ordinary bulk upload');
select pg_temp.login(3);
select is(pg_temp.budget(pg_temp.month(2)) -> 'items' -> 0 ->> 'title', 'Chairs', 'the budget upload goes into the month chosen for it');
select is(jsonb_array_length(pg_temp.budget(pg_temp.month(2)) -> 'items'), 1, 'the ordinary upload does not');

-- Settings.
select throws_ok($$ select set_budget_settings(pg_temp.v('org-a'), 15::smallint, 5::smallint) $$, '42501', 'not_allowed',
  'finance cannot change the settings');
select pg_temp.login(1);
select throws_ok($$ select set_budget_settings(pg_temp.v('org-a'), 30::smallint, 5::smallint) $$, '22023', 'invalid_settings',
  'the day must be 1 to 28');
select lives_ok($$ select set_budget_settings(pg_temp.v('org-a'), 15::smallint, 5::smallint) $$, 'an admin changes them');
select is((pg_temp.budget(pg_temp.month(1)) ->> 'due_date')::date, pg_temp.month(0) + 14, 'next month''s items are due on the 15th of this one');

-- Roles.
reset role;
select ok(exists (select 1 from role_permissions where role_id = pg_temp.v('finance') and permission_key = 'budgets.manage'),
  'finance can manage budgets by default');
select ok(exists (select 1 from role_permissions where role_id = pg_temp.v('admin') and permission_key = 'budgets.manage'),
  'so can admins');
select ok(not exists (select 1 from role_permissions where role_id in (pg_temp.v('staff'), pg_temp.v('hod'))
  and permission_key = 'budgets.manage'), 'staff and heads cannot');
select is((select count(*)::int from audit_logs where org_id = pg_temp.v('org-a') and action = 'budget.sent'), 2,
  'each send is in the audit log');

select * from finish();
rollback;
