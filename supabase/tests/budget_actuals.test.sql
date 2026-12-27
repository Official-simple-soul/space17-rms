begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 4) n;
create function pg_temp.login(p_n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', 'aal2')::text, true);
end $$;
grant execute on function pg_temp.login(int) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Africa/Lagos')::date $$;
create function pg_temp.month(n int) returns date language sql as $$
  select (date_trunc('month', pg_temp.today()) + make_interval(months => n))::date $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (get_request(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.elock(p text) returns int language sql as $$ select (get_expense(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.rlock(p text) returns int language sql as $$ select (get_report(pg_temp.v(p)) ->> 'lock_version')::int $$;
grant execute on function pg_temp.v(text), pg_temp.today(), pg_temp.month(int), pg_temp.lock(text), pg_temp.elock(text),
  pg_temp.rlock(text) to authenticated;

-- 1 admin, 2 head of Field, 3 finance, 4 staff in Field
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select 'org', id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org'));
insert into memberships (org_id, user_id) select pg_temp.v('org'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 4) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org');
insert into departments (org_id, name, code, created_at) values (pg_temp.v('org'), 'Field', 'FLD', now() - interval '1 year');
insert into t select code, id::text from departments where org_id = pg_temp.v('org');
insert into membership_roles (org_id, membership_id, role_id, department_id) values
  (pg_temp.v('org'), pg_temp.v('m1'), pg_temp.v('admin'), null), (pg_temp.v('org'), pg_temp.v('m2'), pg_temp.v('hod'), pg_temp.v('FLD')),
  (pg_temp.v('org'), pg_temp.v('m3'), pg_temp.v('finance'), null), (pg_temp.v('org'), pg_temp.v('m4'), pg_temp.v('staff'), null);
insert into department_members (org_id, department_id, membership_id)
  select pg_temp.v('org'), pg_temp.v('FLD'), pg_temp.v(m) from unnest(array['m2', 'm4']) m;

-- A request from staff, approved by the head; when it is to be paid, finance releases the full amount
-- and the head sends it on.
create function pg_temp.ask(p_key text, p_price bigint, p_category uuid, p_pay bigint default null) returns void
language plpgsql as $$
begin
  perform pg_temp.login(4);
  insert into t select p_key, save_request(pg_temp.v('org'), null, pg_temp.v('FLD'), p_category, 'Item ' || p_key, 'Work', null, '',
    jsonb_build_array(jsonb_build_object('description', 'Item ' || p_key, 'quantity', 1, 'unit_price_minor', p_price)), null,
    'money') ->> 'id';
  perform submit_request(pg_temp.v(p_key), 1);
  perform pg_temp.login(2);
  perform decide_request((get_request(pg_temp.v(p_key)) ->> 'active_step')::uuid, pg_temp.lock(p_key), 'approve', null);
  if p_pay is not null then
    perform pg_temp.login(3);
    perform release_funds(pg_temp.v('org'), array[pg_temp.v(p_key)], pg_temp.today() - 1, 'bank_transfer', 'REF', null);
    perform pg_temp.login(2);
    perform disburse_request(pg_temp.v(p_key), pg_temp.lock(p_key), null);
  end if;
end $$;
create function pg_temp.spend(p_key text, p_date date, p_amount bigint, p_funding text default 'department') returns void
language plpgsql as $$
begin
  perform pg_temp.login(4);
  insert into t select p_key, save_expense(pg_temp.v('org'), null, null, pg_temp.v('FLD'), null, p_date,
    'Printer ink', 'Office Mart', null, null, p_funding, true, 'Lost it',
    jsonb_build_array(jsonb_build_object('description', 'Ink', 'quantity', 1, 'unit_price_minor', p_amount)), null) ->> 'id';
  perform submit_expense(pg_temp.v(p_key), 1);
  perform pg_temp.login(2);
  perform decide_expense(pg_temp.v(p_key), pg_temp.elock(p_key), 'accept', null);
end $$;
create function pg_temp.unit(p_month date) returns jsonb language sql as $$
  select get_month_report(pg_temp.v('org'), p_month) -> 'units' -> 0 $$;
grant execute on function pg_temp.ask(text, bigint, uuid, bigint), pg_temp.spend(text, date, bigint, text),
  pg_temp.unit(date) to authenticated;

set local role authenticated;

-- Two months ago: money given and nothing spent. Last month: a budget, money given, spending reported.
select pg_temp.ask('old', 300000, null, 300000);
select pg_temp.ask('fuel', 400000, null, 400000);
select pg_temp.login(4);
insert into t select 'drop', save_request(pg_temp.v('org'), null, pg_temp.v('FLD'), null, 'Generator', 'Backup', null, '',
  '[{"description":"Generator","quantity":1,"unit_price_minor":900000}]', null, 'money') ->> 'id';
select submit_request(pg_temp.v('drop'), 1);
select pg_temp.login(2);
select decide_request((get_request(pg_temp.v('drop')) ->> 'active_step')::uuid, pg_temp.lock('drop'), 'reject', 'Not this month');

reset role;
update requests set budget_month = pg_temp.month(-2) where id = pg_temp.v('old');
update requests set budget_month = pg_temp.month(-1) where id in (pg_temp.v('fuel'), pg_temp.v('drop'));
update requests set in_budget = true where id in (pg_temp.v('old'), pg_temp.v('fuel'), pg_temp.v('drop'));
set local role authenticated;

select pg_temp.spend('ink', pg_temp.month(-1) + 3, 500000);
select pg_temp.spend('own', pg_temp.month(-1) + 4, 20000, 'personal');
insert into t select 'rep', get_expense(pg_temp.v('ink')) #>> '{report,id}';

-- Before the budget was sent, nothing needs explaining.
select pg_temp.login(2);
select is(get_report(pg_temp.v('rep')) -> 'budget', 'null'::jsonb, 'a month without a sent budget shows no comparison');

reset role;
insert into budget_sends (org_id, month, version, sent_by, total_minor, items)
  values (pg_temp.v('org'), pg_temp.month(-1), 1, pg_temp.v('m3'), 400000,
    jsonb_build_array(jsonb_build_object('id', pg_temp.v('fuel')), jsonb_build_object('id', pg_temp.v('drop'))));
set local role authenticated;

-- Budget against actual on the unit's report.
select pg_temp.login(2);
select is(get_report(pg_temp.v('rep')) #> '{budget,lines}',
  jsonb_build_array(jsonb_build_object('key', 'total', 'category', 'Total', 'budgeted_minor', 400000,
    'spent_minor', 520000, 'flagged', true, 'note', null, 'noted_by', null, 'noted_at', null)),
  'Field was budgeted 4,000 and spent 5,200, so it needs a reason');
select is((get_report(pg_temp.v('rep')) #>> '{budget,variance_pct}')::int, 10, 'the threshold is shown');
select ok((get_report(pg_temp.v('rep')) ->> 'can_explain_variances')::boolean, 'the head can explain it');
select throws_ok($$ select submit_report(pg_temp.v('rep'), pg_temp.rlock('rep'), true) $$, '22023', 'variance_unexplained',
  'the report cannot go until it is explained');
select throws_ok($$ select explain_variance(pg_temp.v('rep'), 'total', 'up') $$, '22023', 'reason_required',
  'a real reason is needed');
select throws_ok($$ select explain_variance(pg_temp.v('rep'), 'none', 'Something') $$, 'P0002', 'not_found',
  'only lines in the comparison can be explained');
select pg_temp.login(4);
select throws_ok($$ select explain_variance(pg_temp.v('rep'), 'total', 'Fuel went up') $$, 'P0002', 'not_found',
  'staff cannot explain it');
select pg_temp.login(2);
select lives_ok($$ select explain_variance(pg_temp.v('rep'), 'total', 'Ink cost more than planned') $$,
  'the head explains it');
select is(get_report(pg_temp.v('rep')) #>> '{budget,lines,0,note}', 'Ink cost more than planned', 'the reason is kept');
select lives_ok($$ select submit_report(pg_temp.v('rep'), pg_temp.rlock('rep'), true) $$, 'and the report goes to finance');

-- Within the threshold, no reason is needed.
reset role;
update organisations set variance_pct = 50 where id = pg_temp.v('org');
set local role authenticated;
select is((get_report(pg_temp.v('rep')) #>> '{budget,lines,0,flagged}')::boolean, false, 'a smaller difference is not flagged');
reset role;
update organisations set variance_pct = 10 where id = pg_temp.v('org');
set local role authenticated;

-- Expenses need no category, and each person picks from their own units.
select pg_temp.login(4);
select results_eq($$ select name from my_departments(pg_temp.v('org')) $$, array['Field'], 'staff see the unit they are in');
select pg_temp.login(1);
select is_empty($$ select 1 from my_departments(pg_temp.v('org')) $$, 'the admin is in no unit');
reset role;
insert into departments (org_id, name, code, archived_at) values (pg_temp.v('org'), 'Old', 'OLD', now()) returning id \gset old_
insert into department_members (org_id, department_id, membership_id) values (pg_temp.v('org'), :'old_id', pg_temp.v('m4'));
set local role authenticated;
select pg_temp.login(4);
select results_eq($$ select name from my_departments(pg_temp.v('org')) $$, array['Field'], 'an archived unit is not offered');
select is((select count(*)::int from categories where org_id = pg_temp.v('org')), 0, 'and no category was needed');

-- The month for the funder.
select pg_temp.login(4);
select throws_ok($$ select get_month_report(pg_temp.v('org'), pg_temp.month(-1)) $$, '42501', 'not_allowed', 'staff cannot read it');
select pg_temp.login(3);
select is(pg_temp.unit(pg_temp.month(-1)) - 'report' - 'variances',
  jsonb_build_object('department', 'Field', 'in_budget', true, 'budget_minor', 400000, 'brought_forward_minor', 300000,
    'released_minor', 400000, 'confirmed_minor', 0, 'given_back_minor', 0, 'spent_minor', 500000, 'corrections_minor', 0,
    'personal_minor', 20000, 'carried_forward_minor', 200000, 'expenses', 2, 'missing_receipts', 2),
  'Field brought 3,000 forward, was given 4,000, spent 5,000 of its own money and carries 2,000 forward');
select is(pg_temp.unit(pg_temp.month(-1)) #>> '{report,status}', 'under_review', 'with its report''s status');
select is(pg_temp.unit(pg_temp.month(-1)) #>> '{variances,0,note}', 'Ink cost more than planned', 'and the explanation');
select is((pg_temp.unit(pg_temp.month(-2)) ->> 'carried_forward_minor')::bigint, 300000::bigint, 'the month before carried 3,000');
select is((pg_temp.unit(pg_temp.month(0)) ->> 'brought_forward_minor')::bigint, 200000::bigint, 'and this month starts with 2,000');
select is((get_month_report(pg_temp.v('org'), pg_temp.month(-1)) -> 'changes' -> 0) - 'number',
  jsonb_build_object('title', 'Generator', 'department', 'Field', 'status', 'rejected', 'asked_minor', 900000,
    'approved_minor', null, 'refund_minor', null, 'added_after_budget', false, 'reason', 'Not this month'),
  'the rejected item is listed as a change, with the reason');
select is(jsonb_array_length(get_month_report(pg_temp.v('org'), pg_temp.month(-1)) -> 'expenses'), 2, 'every expense is listed');
select is(get_month_report(pg_temp.v('org'), pg_temp.month(-1)) #>> '{expenses,0,no_receipt_reason}', 'Lost it',
  'with why a receipt is missing');
select is(get_month_report(pg_temp.v('org'), pg_temp.month(-1)) #>> '{expenses,0,quantity}', '1.000',
  'and the quantity of its one item');

-- Every active unit is in the report, even one with nothing that month; an archived one is not.
reset role;
insert into departments (org_id, name, code) values (pg_temp.v('org'), 'Quiet', 'QUI');
set local role authenticated;
select is((select array_agg(u ->> 'department' order by u ->> 'department')
    from jsonb_array_elements(get_month_report(pg_temp.v('org'), pg_temp.month(-1)) -> 'units') u),
  array['Field', 'Quiet'], 'a unit with no activity is listed, an archived one is not');
select is((select u - 'department' - 'variances' from jsonb_array_elements(get_month_report(pg_temp.v('org'),
    pg_temp.month(-1)) -> 'units') u where u ->> 'department' = 'Quiet'),
  jsonb_build_object('in_budget', true, 'budget_minor', 0, 'brought_forward_minor', 0, 'released_minor', 0, 'confirmed_minor', 0,
    'given_back_minor', 0, 'spent_minor', 0, 'corrections_minor', 0, 'personal_minor', 0, 'carried_forward_minor', 0,
    'report', null, 'expenses', 0, 'missing_receipts', 0),
  'with nothing in it');

-- A unit outside the budget (personal requests) still shows its spending, with no budget and no flag.
select is((get_budget(pg_temp.v('org'), pg_temp.month(-1)) -> 'items') @> '[{"department": "Field"}]', true,
  'Field is in the budget');
select pg_temp.login(1);
select lives_ok($$ select save_department(pg_temp.v('org'), (select id from departments where org_id = pg_temp.v('org')
  and name = 'Field'), 'Field', 'FLD', null, false) $$, 'an admin takes Field out of the budget');
select pg_temp.login(3);
select is((get_budget(pg_temp.v('org'), pg_temp.month(-1)) -> 'items') @> '[{"department": "Field"}]', false,
  'so its requests leave the budget');
select is(pg_temp.unit(pg_temp.month(-1)) - 'report' - 'variances' - 'brought_forward_minor' - 'carried_forward_minor'
    - 'released_minor' - 'confirmed_minor' - 'given_back_minor' - 'corrections_minor' - 'personal_minor',
  jsonb_build_object('department', 'Field', 'in_budget', false, 'budget_minor', 0, 'spent_minor', 500000,
    'expenses', 2, 'missing_receipts', 2),
  'but its spending is still in the report');
select is((pg_temp.unit(pg_temp.month(-1)) #>> '{variances,0,flagged}')::boolean, false, 'and is never flagged');
select is((get_month_report(pg_temp.v('org'), pg_temp.month(-1)) #>> '{changes,0,added_after_budget}')::boolean, false,
  'nor called added after the budget');
select pg_temp.login(1);
select save_department(pg_temp.v('org'), (select id from departments where org_id = pg_temp.v('org') and name = 'Field'),
  'Field', 'FLD', null, null);
select is((select in_budget from departments where org_id = pg_temp.v('org') and name = 'Field'), false,
  'leaving the choice out keeps it');
reset role;
update departments set in_budget = true where org_id = pg_temp.v('org') and name = 'Field';
set local role authenticated;

-- A refund comes off what was given.
select pg_temp.login(4);
select request_refund(pg_temp.v('old'), pg_temp.lock('old'), 'Event was cancelled');
select pg_temp.login(2);
select decide_refund(pg_temp.v('old'), pg_temp.lock('old'), true, null);
select pg_temp.login(4);
select mark_refund_made(pg_temp.v('old'), pg_temp.lock('old'), pg_temp.today(), 'TRF1');
select pg_temp.login(3);
select confirm_refund(pg_temp.v('old'), pg_temp.lock('old'));
select is((pg_temp.unit(pg_temp.month(-2)) ->> 'given_back_minor')::bigint, 300000::bigint, 'the refund shows as given back');
select is((pg_temp.unit(pg_temp.month(-1)) ->> 'brought_forward_minor')::bigint, 0::bigint, 'so nothing is carried from it');

-- Exports are logged.
select lives_ok($$ select log_month_report_export(pg_temp.v('org'), pg_temp.month(-1), 3) $$, 'finance can download it');
reset role;
select is((select after ->> 'kind' from audit_logs where org_id = pg_temp.v('org') and action = 'export.created'), 'month_report',
  'the download is in the audit log');

select * from finish();
rollback;
