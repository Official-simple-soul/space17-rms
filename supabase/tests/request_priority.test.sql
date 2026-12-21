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
grant usage on schema extensions to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.r(p text) returns jsonb language sql as $$ select get_request(pg_temp.v(p)) $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (pg_temp.r(p) ->> 'lock_version')::int $$;
create function pg_temp.save(p_title text, p_priority text default null, p_reason text default null) returns uuid language sql as $$
  select (save_request(pg_temp.v('org'), null, pg_temp.v('FLD'), null, p_title, 'For work', null, '',
    '[{"description": "Thing", "quantity": 1, "unit_price_minor": 100000}]', null, 'money', null, p_priority, p_reason) ->> 'id')::uuid $$;
create function pg_temp.inbox() returns text[] language sql as $$
  select array_agg(x.title order by x.n) from (select title, row_number() over () n from list_requests(pg_temp.v('org'), 'inbox')) x $$;

-- 1 admin; 2 approver for Field; 3 finance; 4 and 5 staff in Field
insert into organisations (name, slug) values ('Org', 'org-prio');
insert into t select 'org', id::text from organisations where slug = 'org-prio';
select app.seed_roles(pg_temp.v('org'));
insert into memberships (org_id, user_id) select pg_temp.v('org'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 5) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org') and system_key is not null;
insert into departments (org_id, name, code) values (pg_temp.v('org'), 'Field', 'FLD');
insert into t select code, id::text from departments where org_id = pg_temp.v('org');
insert into membership_roles (org_id, membership_id, role_id, department_id) values
  (pg_temp.v('org'), pg_temp.v('m1'), pg_temp.v('admin'), null), (pg_temp.v('org'), pg_temp.v('m2'), pg_temp.v('approver'), pg_temp.v('FLD')),
  (pg_temp.v('org'), pg_temp.v('m3'), pg_temp.v('finance'), null), (pg_temp.v('org'), pg_temp.v('m4'), pg_temp.v('staff'), null),
  (pg_temp.v('org'), pg_temp.v('m5'), pg_temp.v('staff'), null);
insert into department_members (org_id, department_id, membership_id) values
  (pg_temp.v('org'), pg_temp.v('FLD'), pg_temp.v('m4')), (pg_temp.v('org'), pg_temp.v('FLD'), pg_temp.v('m5'));
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- Asking
select pg_temp.login(4);
insert into t select 'plain', pg_temp.save('Plain');
select is(pg_temp.r('plain') ->> 'priority', 'normal', 'normal unless chosen');
select throws_ok($$ select pg_temp.save('Bad', 'asap') $$, '22023', 'invalid_priority', 'only the two levels');
select throws_ok($$ select pg_temp.save('Bad', 'low') $$, '22023', 'invalid_priority', 'can wait is gone');
insert into t select 'gen', pg_temp.save('Generator', 'urgent', ' ');
select throws_ok($$ select submit_request(pg_temp.v('gen'), pg_temp.lock('gen')) $$, '22023', 'urgent_reason_missing', 'urgent needs a reason');
select save_request(pg_temp.v('org'), pg_temp.v('gen'), pg_temp.v('FLD'), null, 'Generator', 'For work', null, '',
  '[{"description": "Thing", "quantity": 1, "unit_price_minor": 100000}]', pg_temp.lock('gen'), 'money', null, 'urgent', 'No power');
select save_request(pg_temp.v('org'), pg_temp.v('gen'), pg_temp.v('FLD'), null, 'Generator', 'For work', null, '',
  '[{"description": "Thing", "quantity": 1, "unit_price_minor": 100000}]', pg_temp.lock('gen'), 'money');
select is(pg_temp.r('gen') ->> 'priority_reason', 'No power', 'saving without a priority keeps it');
insert into t select 'paint', pg_temp.save('Paint', 'normal', 'dropped');
select is(pg_temp.r('paint') ->> 'priority_reason', '', 'only urgent keeps a reason');
select submit_request(pg_temp.v('paint'), pg_temp.lock('paint'));
select submit_request(pg_temp.v('plain'), pg_temp.lock('plain'));
select submit_request(pg_temp.v('gen'), pg_temp.lock('gen'));
select is((pg_temp.r('gen') ->> 'can_set_priority')::boolean, false, 'the requester cannot change it once sent');
select throws_ok($$ select set_request_priority(pg_temp.v('plain'), pg_temp.lock('plain'), 'urgent', 'Please hurry') $$, '42501', 'not_allowed',
  'nor through the database');
reset role;
-- Sent one after the other.
update approval_steps st set activated_at = now() - x.ago from approval_runs ru, (values ('paint', interval '3 hours'), ('plain', interval '2 hours'),
  ('gen', interval '1 hour')) x (k, ago) where ru.id = st.run_id and ru.request_id = pg_temp.v(x.k);
select is((select payload ->> 'urgent' from notifications where request_id = pg_temp.v('gen') and type = 'approval_needed'), 'true', 'the notice says urgent');
select is((select payload ? 'urgent' from notifications where request_id = pg_temp.v('plain') and type = 'approval_needed'), false, 'others do not');
set local role authenticated;

-- Approving
select pg_temp.login(2);
select is(pg_temp.inbox(), array['Generator', 'Paint', 'Plain'], 'urgent first, then the oldest');
select is((select array_agg(title) from list_requests(pg_temp.v('org'), 'inbox', p_priority => 'urgent')), array['Generator'], 'filtered by priority');
select is((pg_temp.r('plain') ->> 'can_set_priority')::boolean, true, 'the approver can change it');
select throws_ok($$ select set_request_priority(pg_temp.v('plain'), pg_temp.lock('plain'), 'urgent', '') $$, '22023', 'reason_required', 'with a reason');
select throws_ok($$ select set_request_priority(pg_temp.v('plain'), pg_temp.lock('plain'), 'normal', 'Same again') $$, '22023', 'priority_unchanged', 'to a different level');
select throws_ok($$ select set_request_priority(pg_temp.v('plain'), 0, 'urgent', 'Exam is tomorrow') $$, '22023', 'stale_request', 'on the version they saw');
select set_request_priority(pg_temp.v('plain'), pg_temp.lock('plain'), 'urgent', 'Exam is tomorrow');
select set_request_priority(pg_temp.v('gen'), pg_temp.lock('gen'), 'normal', 'Power is back');
select is(pg_temp.inbox(), array['Plain', 'Paint', 'Generator'], 'the order follows');
select is(pg_temp.r('gen') ->> 'priority_reason', '', 'the old reason goes');
select is(pg_temp.r('gen') #>> '{events,0,type}', 'priority_normal', 'the change is in the activity');
select is(pg_temp.r('gen') #>> '{events,0,body}', 'Power is back', 'with why');
select is(pg_temp.r('plain') ->> 'status', 'pending', 'urgent still needs approval');
select decide_request((pg_temp.r(k) ->> 'active_step')::uuid, pg_temp.lock(k), 'approve', '') from (values ('paint'), ('gen'), ('plain')) x (k);
select pg_temp.login(5);
select throws_ok($$ select set_request_priority(pg_temp.v('gen'), 1, 'urgent', 'Not my request') $$, 'P0002', 'not_found', 'others cannot reach it');

-- Paying
select pg_temp.login(3);
select is((select title from list_payable(pg_temp.v('org')) limit 1), 'Plain', 'urgent comes first in payments due');
-- Kept inside the organisation
select is(jsonb_path_exists(get_budget(pg_temp.v('org')), '$.**.priority'), false, 'the budget does not show it');

-- Uploads
select pg_temp.login(4);
select import_requests(pg_temp.v('org'), jsonb_build_array(
  jsonb_build_object('title', 'Fuel', 'purpose', 'Van', 'department', pg_temp.v('FLD'), 'provision', 'money', 'quantity', '1',
    'unit_price_minor', '5000', 'priority', 'urgent', 'priority_reason', 'Tank is empty'),
  jsonb_build_object('title', 'Mops', 'purpose', 'Hall', 'department', pg_temp.v('FLD'), 'provision', 'money', 'quantity', '1',
    'unit_price_minor', '5000')));
reset role;
select is((select array_agg(title || ':' || priority order by title) from requests where import_batch is not null and org_id = pg_temp.v('org')),
  array['Fuel:urgent', 'Mops:normal'], 'an upload carries it, and an older sheet means normal');
select is((select payload ->> 'urgent_count' from notifications where type = 'requests_imported' and membership_id = pg_temp.v('m2')), '1',
  'the summary counts urgent ones');
select is((select before ->> 'priority' from audit_logs where entity_id = pg_temp.v('gen') and action = 'request.priority_changed'), 'urgent', 'and it is audited');

select * from finish();
rollback;
