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
insert into organisations (name, slug) values ('Org', 'org-many');
insert into t select 'org', id::text from organisations where slug = 'org-many';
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

create function pg_temp.ask(p_key text) returns void language plpgsql as $$
begin
  insert into t values (p_key, pg_temp.save('Request ' || p_key));
  perform submit_request(pg_temp.v(p_key), 1);
end $$;
create function pg_temp.can(p_view text, p_key text) returns boolean language sql as $$
  select can_approve from list_requests(pg_temp.v('org'), p_view) where id = pg_temp.v(p_key) $$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- Three requests from staff, one from another member of staff.
select pg_temp.login(4);
select pg_temp.ask('a'); select pg_temp.ask('b'); select pg_temp.ask('c');
select is(pg_temp.can('mine', 'a'), false, 'nobody can approve their own');
select pg_temp.login(5);
select pg_temp.ask('d');

-- The approver sees which ones they can approve.
select pg_temp.login(2);
select is(pg_temp.can('inbox', 'a'), true, 'the approvals list marks what can be approved');
select is(pg_temp.can('all', 'b'), true, 'and so does the list of all requests');

-- Approving several at once.
select is(approve_requests(pg_temp.v('org'), array[pg_temp.v('a'), pg_temp.v('b')], 'Agreed in the meeting'),
  jsonb_build_object('approved', 2, 'skipped', 0), 'two are approved at once');
select is(pg_temp.r('a') ->> 'status', 'approved', 'each is approved');
select is((pg_temp.r('b') ->> 'approved_minor')::bigint, 100000::bigint, 'in full');
select is(pg_temp.can('all', 'a'), false, 'and can no longer be chosen');
reset role;
select is((select body from request_events where request_id = pg_temp.v('a') and type = 'approved'), 'Agreed in the meeting',
  'the comment goes in each history');
select is((select count(*)::int from notifications where type = 'request_approved' and membership_id = pg_temp.v('m4')), 2,
  'the requester hears about each');
set local role authenticated;
select pg_temp.login(2);
select is(approve_requests(pg_temp.v('org'), array[pg_temp.v('a'), pg_temp.v('c')]),
  jsonb_build_object('approved', 1, 'skipped', 1), 'one already approved is skipped, the rest go through');
select throws_ok($$ select approve_requests(pg_temp.v('org'), array[]::uuid[]) $$, '22023', 'invalid_ids', 'something must be chosen');

-- Someone who cannot approve gets nothing approved.
select pg_temp.login(4);
select is(approve_requests(pg_temp.v('org'), array[pg_temp.v('d')]),
  jsonb_build_object('approved', 0, 'skipped', 1), 'staff cannot approve');
select pg_temp.login(5);
select is(pg_temp.r('d') ->> 'status', 'pending', 'and it still waits');

select * from finish();
rollback;
