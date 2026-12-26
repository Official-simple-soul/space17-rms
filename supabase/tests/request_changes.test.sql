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
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (get_request(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.st(p text) returns text language sql as $$ select get_request(pg_temp.v(p)) ->> 'status' $$;
create function pg_temp.can(p text, k text) returns boolean language sql as $$ select (get_request(pg_temp.v(p)) ->> k)::boolean $$;
create function pg_temp.events(p text) returns text[] language sql as $$
  select array(select e ->> 'type' from jsonb_array_elements(get_request(pg_temp.v(p)) -> 'events') e
    order by (e ->> 'id')::bigint) $$;
grant execute on function pg_temp.v(text), pg_temp.lock(text), pg_temp.st(text), pg_temp.can(text, text),
  pg_temp.events(text) to authenticated;

-- 1 admin, 2 approver for Field, 3 finance, 4 staff in Field, 5 staff in Field
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select slug, id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org-a'));
insert into memberships (org_id, user_id)
  select pg_temp.v('org-a'), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 5) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org-a');
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org-a');
insert into departments (org_id, name, code) values (pg_temp.v('org-a'), 'Field', 'FLD'), (pg_temp.v('org-a'), 'Empty', 'EMP');
insert into t select code, id::text from departments where org_id = pg_temp.v('org-a');
insert into membership_roles (org_id, membership_id, role_id)
  select pg_temp.v('org-a'), pg_temp.v(m), pg_temp.v(r) from (values ('m1', 'admin'), ('m3', 'finance'), ('m4', 'staff'), ('m5', 'staff')) x (m, r);
insert into membership_roles (org_id, membership_id, role_id, department_id)
  values (pg_temp.v('org-a'), pg_temp.v('m2'), pg_temp.v('approver'), pg_temp.v('FLD'));
insert into department_members (org_id, department_id, membership_id)
  select pg_temp.v('org-a'), pg_temp.v('FLD'), pg_temp.v(m) from unnest(array['m4', 'm5']) m;

create function pg_temp.make(p_key text, p_provision text default 'money', p_price bigint default 100000) returns void
language plpgsql as $$
begin
  perform pg_temp.login(4);
  insert into t select p_key, save_request(pg_temp.v('org-a'), null, pg_temp.v('FLD'), null, 'Venue', 'End of year party', null, '',
    jsonb_build_array(jsonb_build_object('description', 'Venue hire', 'quantity', 1, 'unit_price_minor', p_price)), null,
    p_provision => p_provision) ->> 'id';
  perform submit_request(pg_temp.v(p_key), 1);
end $$;
create function pg_temp.approve(p_key text) returns void language plpgsql as $$
begin
  perform pg_temp.login(2);
  perform decide_request((get_request(pg_temp.v(p_key)) ->> 'active_step')::uuid, pg_temp.lock(p_key), 'approve', null);
end $$;
-- Finance releases what is left of the approved amount, and the approver sends it on.
create function pg_temp.pay(p_key text) returns void language plpgsql as $$
begin
  perform pg_temp.login(3);
  perform release_funds(pg_temp.v('org-a'), array[pg_temp.v(p_key)], current_date - 1, 'bank_transfer', 'REF', null);
  perform pg_temp.login(2);
  perform disburse_request(pg_temp.v(p_key), pg_temp.lock(p_key), null);
end $$;
grant execute on function pg_temp.make(text, text, bigint), pg_temp.approve(text), pg_temp.pay(text) to authenticated;

set local role authenticated;

-- A provided item can be sent without a price.
select lives_ok($$ select pg_temp.make('item', 'provide', 0) $$, 'a provided item needs no price');
select is(pg_temp.st('item'), 'pending', 'and goes for approval');
select pg_temp.login(4);
select throws_ok($$ select pg_temp.make('free', 'money', 0) $$, '22023', 'invalid_items', 'money still needs a price');

-- Changing a request that waits for approval.
select pg_temp.make('a');
select ok(pg_temp.can('a', 'can_change'), 'the requester can change a pending request');
select pg_temp.login(5);
select throws_ok($$ select change_request(pg_temp.v('a'), 2, 'Price went up') $$, 'P0002', 'not_found', 'nobody else can');
select pg_temp.login(4);
select throws_ok($$ select change_request(pg_temp.v('a'), pg_temp.lock('a'), 'up') $$, '22023', 'reason_required', 'a reason is needed');
select lives_ok($$ select change_request(pg_temp.v('a'), pg_temp.lock('a'), 'The venue raised its price') $$, 'the requester takes it back');
select is(pg_temp.st('a'), 'returned', 'it comes back to them to edit');
select is((get_request(pg_temp.v('a')) -> 'chat' -> 'messages' -> 0 ->> 'body'), 'The venue raised its price', 'the reason is in the conversation');
select is(pg_temp.events('a'), array['submitted', 'edited'], 'and in the activity');
reset role;
select ok(exists (select 1 from notifications where request_id = pg_temp.v('a') and type = 'request_changing'
  and membership_id = pg_temp.v('m2')), 'the approver is told');
select ok(not exists (select 1 from approval_runs where request_id = pg_temp.v('a') and status = 'active'), 'the approval is stopped');
set local role authenticated;
select pg_temp.login(4);
select lives_ok($$ select save_request(pg_temp.v('org-a'), pg_temp.v('a'), pg_temp.v('FLD'), null, 'Venue', 'End of year party', null, '',
  '[{"description":"Venue hire","quantity":1,"unit_price_minor":150000}]', pg_temp.lock('a'), 'money') $$, 'they edit it');
select lives_ok($$ select submit_request(pg_temp.v('a'), pg_temp.lock('a')) $$, 'and send it again');
select is(pg_temp.st('a'), 'pending', 'approval starts again');
select ok(not pg_temp.can('a', 'can_reopen'), 'nothing to reopen before payment');

-- Paid, then the cost went up and the approver agrees to a change.
select pg_temp.approve('a');
select pg_temp.pay('a');
select pg_temp.login(2);
select is(pg_temp.st('a'), 'paid', 'paid, not yet confirmed');
select ok(pg_temp.can('a', 'can_reopen'), 'the approver can agree to a change');
select pg_temp.login(5);
select throws_ok($$ select reopen_request(pg_temp.v('a'), pg_temp.lock('a'), 'Fine by me') $$, 'P0002', 'not_found', 'other staff cannot');
select pg_temp.login(3);
select throws_ok($$ select reopen_request(pg_temp.v('a'), pg_temp.lock('a'), 'Fine by me') $$, '42501', 'not_allowed', 'nor Finance');
select pg_temp.login(4);
select throws_ok($$ select withdraw_request(pg_temp.v('a'), pg_temp.lock('a'), 'No longer needed') $$, '22023', 'request_locked',
  'a paid request cannot be withdrawn');
select pg_temp.login(2);
select lives_ok($$ select reopen_request(pg_temp.v('a'), pg_temp.lock('a'), 'Agreed: the venue now costs 200,000') $$, 'the approver agrees');
select is(pg_temp.st('a'), 'returned', 'it goes back to the requester');
select pg_temp.login(4);
select throws_ok($$ select withdraw_request(pg_temp.v('a'), pg_temp.lock('a'), 'No longer needed') $$, '22023', 'refund_first',
  'with money given, it has to be refunded instead of withdrawn');
select lives_ok($$ select confirm_payment((get_request(pg_temp.v('a')) -> 'payments' -> 0 ->> 'id')::uuid) $$,
  'confirming the earlier payment still works');
select is(pg_temp.st('a'), 'returned', 'without changing where the request is');
select save_request(pg_temp.v('org-a'), pg_temp.v('a'), pg_temp.v('FLD'), null, 'Venue', 'End of year party', null, '',
  '[{"description":"Venue hire","quantity":1,"unit_price_minor":200000}]', pg_temp.lock('a'), 'money');
select submit_request(pg_temp.v('a'), pg_temp.lock('a'));
select pg_temp.approve('a');
select is(pg_temp.st('a'), 'part_paid', 'once approved again, what was paid counts');
select pg_temp.login(4);
select is((get_request(pg_temp.v('a')) ->> 'paid_minor')::bigint, 150000::bigint, 'only the difference is left to pay');
select is(pg_temp.events('a'), array['submitted', 'edited', 'submitted', 'approved', 'funds_released', 'disbursed', 'reopened', 'payment_confirmed',
  'submitted', 'approved'], 'every step is in the activity');

-- No agreement: the money is given back.
select pg_temp.make('b');
select pg_temp.approve('b');
select pg_temp.pay('b');
select pg_temp.login(4);
select ok(pg_temp.can('b', 'can_refund'), 'the requester can offer a refund');
select throws_ok($$ select request_refund(pg_temp.v('b'), pg_temp.lock('b'), 'no') $$, '22023', 'reason_required', 'with a reason');
select lives_ok($$ select request_refund(pg_temp.v('b'), pg_temp.lock('b'), 'The fee went up and it was not agreed') $$,
  'the requester asks to refund');
select is(pg_temp.st('b'), 'refund_requested', 'waiting for the approver');
select is((get_request(pg_temp.v('b')) -> 'refund' ->> 'amount_minor')::bigint, 100000::bigint, 'for everything paid');
select throws_ok($$ select decide_refund(pg_temp.v('b'), pg_temp.lock('b'), true, null) $$, '42501', 'not_allowed',
  'the requester cannot approve their own refund');
select pg_temp.login(2);
select ok(pg_temp.can('b', 'can_decide_refund'), 'the approver decides');
select throws_ok($$ select decide_refund(pg_temp.v('b'), pg_temp.lock('b'), false, '') $$, '22023', 'reason_required',
  'declining needs a reason');
select lives_ok($$ select decide_refund(pg_temp.v('b'), pg_temp.lock('b'), false, 'Talk to me first') $$, 'the approver can decline');
select is(pg_temp.st('b'), 'paid', 'which puts it back where it was');
select pg_temp.login(4);
select request_refund(pg_temp.v('b'), pg_temp.lock('b'), 'We talked and it is not going ahead');
select pg_temp.login(2);
select lives_ok($$ select decide_refund(pg_temp.v('b'), pg_temp.lock('b'), true, null) $$, 'the approver approves the refund');
select is(pg_temp.st('b'), 'refund_approved', 'the requester can send it back');
select pg_temp.login(4);
select throws_ok($$ select mark_refund_made(pg_temp.v('b'), pg_temp.lock('b'), current_date + 1, null) $$, '22023', 'invalid_paid_on',
  'the date cannot be in the future');
select lives_ok($$ select mark_refund_made(pg_temp.v('b'), pg_temp.lock('b'), current_date, 'TRF-881') $$, 'the requester sends it back');
select is(pg_temp.st('b'), 'refund_made', 'waiting to be confirmed');
select throws_ok($$ select confirm_refund(pg_temp.v('b'), pg_temp.lock('b')) $$, '42501', 'not_allowed', 'not by the requester');
select pg_temp.login(5);
select throws_ok($$ select confirm_refund(pg_temp.v('b'), 1) $$, 'P0002', 'not_found', 'nor by other staff');
select pg_temp.login(3);
select ok(pg_temp.can('b', 'can_confirm_refund'), 'Finance can see and confirm it');
select pg_temp.login(2);
select lives_ok($$ select confirm_refund(pg_temp.v('b'), pg_temp.lock('b')) $$, 'the approver confirms it arrived');
select is(pg_temp.st('b'), 'refunded', 'the request is closed');
select is(pg_temp.events('b'), array['submitted', 'approved', 'funds_released', 'disbursed', 'refund_requested', 'refund_declined', 'refund_requested',
  'refund_approved', 'refund_made', 'refund_confirmed'], 'every step is in the activity');
reset role;
select is((select array_agg(type order by type) from notifications where request_id = pg_temp.v('b')
  and type like 'refund%' and membership_id = pg_temp.v('m4')),
  array['refund_approved', 'refund_confirmed', 'refund_declined'], 'the requester hears each decision');
select ok(exists (select 1 from notifications where request_id = pg_temp.v('b') and type = 'refund_made'
  and membership_id = pg_temp.v('m3')), 'whoever paid hears the money came back');
set local role authenticated;
select pg_temp.login(4);
select is((select to_confirm from my_work(pg_temp.v('org-a'))), 0::bigint, 'a refunded payment is not left to confirm');
reset role;

-- Sending many requests from a spreadsheet.
set local role authenticated;
select pg_temp.login(5);
select throws_ok($$ select import_requests(pg_temp.v('org-a'), '[{"title":"x"}]') $$, '22023', 'invalid_import', 'rows are checked');
select throws_ok($$ select import_requests(pg_temp.v('org-a'), jsonb_build_array(
  jsonb_build_object('title', 'Chairs', 'purpose', 'Hall', 'department', pg_temp.v('FLD'), 'provision', 'money',
    'quantity', '10', 'unit_price_minor', '500000', 'needed_by', '', 'supplier', ''),
  jsonb_build_object('title', 'Tables', 'purpose', 'Hall', 'department', pg_temp.v('EMP'), 'provision', 'money',
    'quantity', '2', 'unit_price_minor', '900000', 'needed_by', '', 'supplier', ''))) $$,
  '22023', 'department_unavailable', 'all rows are sent or none');
reset role;
select is((select count(*)::int from requests where requester_id = pg_temp.v('m5')), 0, 'nothing was left behind');
set local role authenticated;
select pg_temp.login(5);
select lives_ok($$ select import_requests(pg_temp.v('org-a'), jsonb_build_array(
  jsonb_build_object('title', 'Chairs', 'purpose', 'Hall', 'department', pg_temp.v('FLD'), 'provision', 'money',
    'quantity', '10', 'unit_price_minor', '500000', 'needed_by', '', 'supplier', 'Ikeja market'),
  jsonb_build_object('title', 'Projector', 'purpose', 'Talks', 'department', pg_temp.v('FLD'), 'provision', 'provide',
    'quantity', '1', 'unit_price_minor', '0', 'needed_by', (current_date + 30)::text, 'supplier', ''))) $$,
  'a person sends two requests at once');
reset role;
select is((select array_agg(status order by title) from requests where requester_id = pg_temp.v('m5')),
  array['pending', 'pending'], 'both are waiting for approval');
select is((select total_minor from requests where requester_id = pg_temp.v('m5') and title = 'Chairs'), 5000000::bigint,
  'quantity times unit cost');
select is((select count(*)::int from notifications where membership_id = pg_temp.v('m2') and type = 'approval_needed'
  and request_id in (select id from requests where requester_id = pg_temp.v('m5'))), 0, 'the approver is not flooded');
select is((select payload ->> 'title' from notifications where membership_id = pg_temp.v('m2') and type = 'requests_imported'),
  '2 requests', 'but gets one notice for the upload');
select ok(exists (select 1 from email_outbox o join notifications n on n.id = o.notification_id
  where n.type = 'requests_imported'), 'by email too');

-- Sending a sheet as one job: the rows become the items of a single request.
create temp table job_rows as select jsonb_build_array(
  jsonb_build_object('title', 'Tap 1/2 inch', 'purpose', 'x', 'department', pg_temp.v('FLD'), 'provision', 'money',
    'quantity', '3', 'unit_price_minor', '100000', 'needed_by', (current_date + 20)::text, 'supplier', 'Eket market'),
  jsonb_build_object('title', 'Flush handle', 'purpose', 'y', 'department', pg_temp.v('FLD'), 'provision', 'money',
    'quantity', '6', 'unit_price_minor', '350000', 'needed_by', (current_date + 10)::text, 'supplier', 'Eket market',
    'priority', 'urgent', 'priority_reason', 'Water is leaking'),
  jsonb_build_object('title', 'Logistics', 'purpose', 'z', 'department', pg_temp.v('FLD'), 'provision', 'money',
    'quantity', '1', 'unit_price_minor', '600000', 'needed_by', '', 'supplier', 'Eket market')) as rows;
grant select on job_rows to authenticated;
set local role authenticated;
select pg_temp.login(5);
select throws_ok($$ select import_requests(pg_temp.v('org-a'), (select rows from job_rows), '{"title":"x","purpose":"Leaks"}') $$,
  '22023', 'invalid_job', 'a job needs a name');
select throws_ok($$ select import_requests(pg_temp.v('org-a'),
  (select jsonb_set(rows, '{2,provision}', '"provide"') from job_rows), '{"title":"Fix the taps","purpose":"Leaks"}') $$,
  '22023', 'job_mixed', 'one job is asked for one way');
select is(import_requests(pg_temp.v('org-a'), (select rows from job_rows),
  '{"title":" Fix the taps ","purpose":"Water is leaking in the rooms"}') ->> 'count', '1', 'a job is one request');
reset role;
select is((select array[title, purpose, status, priority, priority_reason, preferred_supplier, needed_by::text, total_minor::text]
  from requests where requester_id = pg_temp.v('m5') and title = 'Fix the taps'),
  array['Fix the taps', 'Water is leaking in the rooms', 'pending', 'urgent', 'Water is leaking', 'Eket market',
    (current_date + 10)::text, '3000000'], 'named by the person, urgent if any item is, needed by the earliest date');
select is((select array_agg(i.description || ' ' || i.quantity::int order by i.position) from request_items i
  join requests r on r.id = i.request_id where r.title = 'Fix the taps'),
  array['Tap 1/2 inch 3', 'Flush handle 6', 'Logistics 1'], 'each row is an item, in sheet order');
select is((select count(*)::int from notifications where membership_id = pg_temp.v('m2') and type = 'approval_needed'
  and request_id = (select id from requests where title = 'Fix the taps')), 1, 'the approver hears about it like any request');

select * from finish();
rollback;
