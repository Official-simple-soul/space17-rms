begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test.local', now(), 'authenticated', 'authenticated',
  jsonb_build_object('full_name', 'User ' || n) from generate_series(1, 6) n;
create function pg_temp.login(p_n int, p_aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', p_aal)::text, true);
end $$;
grant execute on function pg_temp.login(int, text) to authenticated, service_role;
grant usage on schema extensions to authenticated, service_role;
create temp table t (k text primary key, v text); grant all on t to authenticated, service_role;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.lock(p text) returns int language sql as $$ select (get_request(pg_temp.v(p)) ->> 'lock_version')::int $$;
create function pg_temp.st(p text) returns text language sql as $$ select get_request(pg_temp.v(p)) ->> 'status' $$;
grant execute on function pg_temp.v(text), pg_temp.lock(text), pg_temp.st(text) to authenticated, service_role;

-- 1 admin, 2 approver, 3 finance who also requests, 4 staff, 5 other organisation's finance, 6 second finance
insert into organisations (name, slug) values ('Org A', 'org-a'), ('Org B', 'org-b');
insert into t select slug, id::text from organisations where slug in ('org-a', 'org-b');
select app.seed_roles(pg_temp.v('org-a')); select app.seed_roles(pg_temp.v('org-b'));
insert into memberships (org_id, user_id)
  select pg_temp.v(case when n = 5 then 'org-b' else 'org-a' end), ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 6) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id in (pg_temp.v('org-a'), pg_temp.v('org-b'));
insert into t select system_key, id::text from roles where org_id = pg_temp.v('org-a');
insert into departments (org_id, name, code) values (pg_temp.v('org-a'), 'Field', 'FLD');
insert into t select code, id::text from departments where org_id = pg_temp.v('org-a');
insert into membership_roles (org_id, membership_id, role_id)
  select pg_temp.v('org-a'), pg_temp.v(m), pg_temp.v(r) from (values ('m1', 'admin'), ('m3', 'finance'), ('m4', 'staff'), ('m6', 'finance')) x (m, r);
insert into membership_roles (org_id, membership_id, role_id, department_id)
  values (pg_temp.v('org-a'), pg_temp.v('m2'), pg_temp.v('approver'), pg_temp.v('FLD'));
insert into membership_roles (org_id, membership_id, role_id)
  select pg_temp.v('org-b'), pg_temp.v('m5'), id from roles where org_id = pg_temp.v('org-b') and system_key = 'finance';
insert into department_members (org_id, department_id, membership_id)
  select pg_temp.v('org-a'), pg_temp.v('FLD'), pg_temp.v(m) from unnest(array['m3', 'm4']) m;
insert into categories (org_id, name) values (pg_temp.v('org-a'), 'Supplies'), (pg_temp.v('org-a'), 'Gifts');
insert into t select upper(left(name, 3)), id::text from categories where org_id = pg_temp.v('org-a');

create function pg_temp.make(p_key text, p_user int, p_cat text) returns void language plpgsql as $$
begin
  perform pg_temp.login(p_user);
  insert into t select p_key, save_request(pg_temp.v('org-a'), null, pg_temp.v('FLD'), pg_temp.v(p_cat), 'Request', 'For the office', null, '',
    '[{"description":"Item","quantity":1,"unit_price_minor":100000}]', null, p_provision => 'money') ->> 'id';
  perform submit_request(pg_temp.v(p_key), 1);
  perform pg_temp.login(2);
  perform decide_request((get_request(pg_temp.v(p_key)) ->> 'active_step')::uuid, pg_temp.lock(p_key), 'approve', null);
end $$;
create function pg_temp.release(p_key text, p_on date default current_date - 1) returns uuid language plpgsql as $$
begin
  perform release_funds(pg_temp.v('org-a'), array[pg_temp.v(p_key)], p_on, 'bank_transfer', 'REF', null);
  return (select (x ->> 'id')::uuid from jsonb_array_elements(get_request(pg_temp.v(p_key)) -> 'payments') x
    order by x ->> 'number' desc limit 1);
end $$;
grant execute on function pg_temp.make(text, int, text), pg_temp.release(text, date) to authenticated;

set local role authenticated;
select pg_temp.make('r', 4, 'SUP');
select is(pg_temp.st('r'), 'approved', 'ready to pay');
select throws_ok($$ select * from payments $$, '42501', null, 'payments cannot be read directly');
select throws_ok($$ select * from bank_accounts $$, '42501', null, 'bank details cannot be read directly');

-- Bank details
select pg_temp.login(4);
select throws_ok($$ select save_bank_account(pg_temp.v('org-a'), 'GTBank', 'User 4', '12345') $$, '22023', 'invalid_account', 'account numbers are checked');
select lives_ok($$ select save_bank_account(pg_temp.v('org-a'), 'GTBank', 'User 4', '0123 456 789') $$, 'owner saves');
select is((select last_digits from my_bank_account(pg_temp.v('org-a'))), '6789', 'owner sees the last digits');
select throws_ok($$ select reveal_bank_account(pg_temp.v('r')) $$, '42501', 'own_payment', 'the requester cannot reveal through their own request');
reset role;
select ok(not exists (select 1 from bank_accounts b where to_jsonb(b)::text like '%0123456789%'), 'the number is not stored in the table');
select ok(not exists (select 1 from audit_logs a where to_jsonb(a)::text like '%0123456789%'), 'nor in the audit log');
select ok(not exists (select 1 from vault.secrets s where s.secret like '%0123456789%'), 'and is encrypted in the vault');
set local role authenticated;
select pg_temp.login(2);
select throws_ok($$ select reveal_bank_account(pg_temp.v('r')) $$, '22023', 'not_payable', 'the approver sees it only once funds are released');
select is(get_request(pg_temp.v('r')) -> 'bank', 'null'::jsonb, 'not even masked');
select pg_temp.login(5);
select throws_ok($$ select reveal_bank_account(pg_temp.v('r')) $$, 'P0002', 'not_found', 'another organisation cannot reveal');
select pg_temp.login(3);
select throws_ok($$ select reveal_bank_account(pg_temp.v('r')) $$, '42501', 'not_allowed', 'finance releases to the approver, so never needs it');
select pg_temp.login(4);
select save_bank_account(pg_temp.v('org-a'), 'UBA', 'User 4', '1111111111');
select is((select bank_name from my_bank_account(pg_temp.v('org-a'))), 'UBA', 'details can change');
select is((select count(*)::int from list_notifications(pg_temp.v('org-a')) where type = 'bank_details_changed'), 2, 'the owner is told each time');
reset role;
select is((select count(*)::int from vault.secrets where name like 'bank:%' and name = 'bank:' || pg_temp.v('m4')), 1, 'one secret per person');
set local role authenticated;

-- Releasing funds
select pg_temp.login(4);
select throws_ok($$ select pg_temp.release('r') $$, '42501', 'not_allowed', 'staff cannot release funds');
select pg_temp.login(5);
select throws_ok($$ select release_funds(pg_temp.v('org-b'), array[pg_temp.v('r')], current_date, 'cash', null, null) $$, 'P0002', 'not_found', 'another organisation cannot release');
select throws_ok($$ select * from list_payable(pg_temp.v('org-a')) $$, '42501', 'not_allowed', 'or list');
select pg_temp.login(3, 'aal1');
select throws_ok($$ select pg_temp.release('r') $$, '42501', 'mfa_required', 'releasing needs MFA');
select pg_temp.login(3);
select throws_ok($$ select pg_temp.release('r', current_date + 3) $$, '22023', 'invalid_paid_on', 'a future date fails');
select throws_ok($$ select release_funds(pg_temp.v('org-a'), '{}', current_date, 'cash', null, null) $$, '22023', 'invalid_selection', 'something must be chosen');
select is((select status from list_payable(pg_temp.v('org-a'))), 'approved', 'it waits for funds');

-- Needs review
select throws_ok($$ select flag_request(pg_temp.v('r'), pg_temp.lock('r'), 'Hm') $$, '22023', 'reason_required', 'a question is needed');
select lives_ok($$ select flag_request(pg_temp.v('r'), pg_temp.lock('r'), 'Which supplier is this from?') $$, 'finance asks');
select is(pg_temp.st('r'), 'needs_review', 'it needs review');
select is((select count(*)::int from list_payable(pg_temp.v('org-a'), p_status => 'needs_review')), 1, 'finance lists those needing review');
select is((select count(*)::int from list_payable(pg_temp.v('org-a'), p_status => 'approved')), 0, 'apart from the rest');
select throws_ok($$ select flag_request(pg_temp.v('r'), pg_temp.lock('r'), 'Another question') $$, '22023', 'request_locked', 'once');
reset role;
select ok(exists (select 1 from messages where body = 'Which supplier is this from?'), 'the question is in the conversation');
set local role authenticated;
select pg_temp.login(2);
select is((select count(*)::int from list_notifications(pg_temp.v('org-a')) where type = 'request_needs_review'), 1, 'the approver is told');
select ok((get_request(pg_temp.v('r')) ->> 'can_reopen')::boolean, 'and can return it to the requester');

-- Released: the full amount, which ends the review
select pg_temp.login(3);
insert into t select 'p1', pg_temp.release('r')::text;
select is(pg_temp.st('r'), 'funds_released', 'funds released');
select is((get_request(pg_temp.v('r')) ->> 'paid_minor')::bigint, 100000::bigint, 'the full approved amount');
select is((select count(*)::int from list_payable(pg_temp.v('org-a'))), 0, 'it leaves the queue');
select throws_ok($$ select pg_temp.release('r') $$, '22023', 'not_payable', 'and is released once');
select matches((select string_agg(number, ',' order by number) from list_payments(pg_temp.v('org-a'))), '^PAY-\d{4}-0001$', 'releases are numbered');
select throws_ok($$ select disburse_request(pg_temp.v('r'), pg_temp.lock('r'), null) $$, '42501', 'not_allowed', 'finance does not disburse');
select pg_temp.login(4);
select throws_ok($$ select confirm_payment(pg_temp.v('p1')) $$, '22023', 'not_disbursed', 'the requester waits for the approver');
select is((select to_confirm from my_work(pg_temp.v('org-a'))), 0::bigint, 'nothing to confirm yet');

-- Disbursed by the approver
select pg_temp.login(2, 'aal1');
select is((select count(*)::int from list_notifications(pg_temp.v('org-a')) where type = 'funds_released'), 1, 'the approver is told');
select is((select to_hand_over from my_work(pg_temp.v('org-a'))), 1::bigint, 'and has it to send');
select is(get_request(pg_temp.v('r')) -> 'bank' ->> 'last_digits', '1111', 'sees the masked details');
select is(reveal_bank_account(pg_temp.v('r')), '1111111111', 'and reveals the number');
select ok((get_request(pg_temp.v('r')) ->> 'can_disburse')::boolean, 'the approver can mark it sent');
select lives_ok($$ select disburse_request(pg_temp.v('r'), pg_temp.lock('r'), 'Sent by transfer') $$, 'and does');
select is(pg_temp.st('r'), 'paid', 'disbursed');
select throws_ok($$ select disburse_request(pg_temp.v('r'), pg_temp.lock('r'), null) $$, '22023', 'not_ready', 'once');
reset role;
select is((select count(*)::int from audit_logs where action = 'bank_details.revealed' and org_id = pg_temp.v('org-a')), 1, 'every reveal is recorded');
set local role authenticated;

-- Confirmed by the requester, and voided
select pg_temp.login(3);
select throws_ok($$ select confirm_payment(pg_temp.v('p1')) $$, 'P0002', 'not_found', 'only the requester confirms');
select pg_temp.login(4);
select is((select count(*)::int from list_notifications(pg_temp.v('org-a')) where type = 'request_disbursed'), 1, 'the requester is told');
select is((select to_confirm from my_work(pg_temp.v('org-a'))), 1::bigint, 'and has it to confirm');
select is(get_request(pg_temp.v('r')) -> 'disbursement' ->> 'note', 'Sent by transfer', 'with the note');
select confirm_payment(pg_temp.v('p1')); select confirm_payment(pg_temp.v('p1'));
select is(pg_temp.st('r'), 'received', 'received');
select throws_ok($$ select void_payment(pg_temp.v('p1'), pg_temp.lock('r'), 'Bounced back') $$, '42501', 'not_allowed', 'staff cannot void');
select pg_temp.login(6);
select throws_ok($$ select void_payment(pg_temp.v('p1'), pg_temp.lock('r'), ' ') $$, '22023', 'reason_required', 'voiding needs a reason');
select lives_ok($$ select void_payment(pg_temp.v('p1'), pg_temp.lock('r'), 'Bounced back') $$, 'finance voids');
select is(pg_temp.st('r'), 'approved', 'the money is due again');
select is(get_request(pg_temp.v('r')) -> 'disbursement', 'null'::jsonb, 'and no longer counts as sent');
select is((select count(*)::int from list_payable(pg_temp.v('org-a'))), 1, 'it is back in the queue');
select throws_ok($$ select void_payment(pg_temp.v('p1'), pg_temp.lock('r'), 'Again please') $$, '22023', 'void_closed', 'a payment is voided once');

-- Separation, and releasing a whole budget
select pg_temp.make('own', 3, 'SUP');
select pg_temp.make('g', 4, 'GIF');
select pg_temp.login(3);
select throws_ok($$ select pg_temp.release('own') $$, '42501', 'own_payment', 'nobody releases their own request');
select throws_ok($$ select flag_request(pg_temp.v('own'), pg_temp.lock('own'), 'Is this right?') $$, '42501', 'own_payment', 'or questions it');
select throws_ok($$ select reveal_bank_account(pg_temp.v('own')) $$, '42501', 'own_payment', 'or reveals through it');
select ok((select is_own from list_payable(pg_temp.v('org-a')) where id = pg_temp.v('own')), 'the queue marks it');
select is((select to_pay from my_work(pg_temp.v('org-a'))), 2::bigint, 'and does not count it');
-- Only budget items are released by budget; an ordinary request is released on its own.
reset role;
update requests set in_budget = true where id in (pg_temp.v('own'), pg_temp.v('g'), pg_temp.v('r'));
set local role authenticated;
select pg_temp.make('urgent', 4, 'SUP');
select pg_temp.login(3);
select results_eq($$ select requests, ready, needs_review, amount_minor from list_release_budgets(pg_temp.v('org-a')) $$,
  $$ values (3::bigint, 2::bigint, 0::bigint, 200000::bigint) $$, 'by budget: what is ready to release');
select is(release_budget(pg_temp.v('org-a'), (select month from list_release_budgets(pg_temp.v('org-a'))),
  current_date, 'bank_transfer', null, null, pg_temp.v('FLD')), 2, 'the whole budget is released at once');
select is(pg_temp.st('g'), 'funds_released', 'each request in it');
select is(pg_temp.st('own'), 'approved', 'except their own');
select throws_ok($$ select release_budget(pg_temp.v('org-a'), (select month from list_release_budgets(pg_temp.v('org-a'))),
  current_date, 'cash', null, null) $$, '22023', 'nothing_to_release', 'nothing is left');
select is(pg_temp.st('urgent'), 'approved', 'an ordinary request is not released with the budget');
select ok(exists (select 1 from list_payable(pg_temp.v('org-a')) where id = pg_temp.v('urgent') and budget_month is null),
  'it waits in the queue, with no budget');
insert into t select 'p3', (select (x ->> 'id') from jsonb_array_elements(get_request(pg_temp.v('g')) -> 'payments') x limit 1);
reset role;
select throws_ok($$ update payments set status = 'voided' where id = pg_temp.v('p3') $$, '23514', null, 'a void always has who and why');
set local role authenticated;

-- Proof
select pg_temp.login(4);
select throws_ok($$ select start_payment_proof(pg_temp.v('p3'), 'x.pdf', 'application/pdf', 5) $$, 'P0002', 'not_found', 'only the recorder adds proof');
select pg_temp.login(3);
insert into t select 'proof', start_payment_proof(pg_temp.v('p3'), 'x.pdf', 'application/pdf', 5) ->> 'id';
select is((select count(*)::int from get_pending_attachment(pg_temp.v('proof'))), 1, 'the recorder can finish it');
reset role; select finish_attachment(pg_temp.v('proof'), 5, 'abc'); set local role authenticated;
select pg_temp.login(4);
select is((select file_name from get_attachment(pg_temp.v('proof'))), 'x.pdf', 'the requester can open it');
select is(jsonb_array_length(get_request(pg_temp.v('g')) -> 'attachments'), 0, 'proof is not mixed with request files');
select throws_ok($$ select remove_attachment(pg_temp.v('proof')) $$, '22023', 'request_locked', 'and cannot be removed');

-- Email outbox
reset role;
select ok(not exists (select 1 from email_outbox o join notifications n on n.id = o.notification_id where n.type in ('request_comment', 'payment_confirmed')), 'only important events are emailed');
set local role authenticated;
select throws_ok($$ select * from claim_emails(5) $$, '42501', null, 'clients cannot take emails');
reset role;
update notifications set read_at = now() where id = (select o.notification_id from email_outbox o
  join notifications n on n.id = o.notification_id where n.org_id = pg_temp.v('org-a') order by o.created_at, o.id limit 1);
set local role service_role;
insert into t select 'e', (select id from claim_emails(1))::text;
select is((select count(*)::int from claim_emails(50) where id = pg_temp.v('e')), 0, 'a claimed email is not taken twice');
select finish_email(pg_temp.v('e'), 1::smallint, true);
reset role;
select is((select status from email_outbox where id = pg_temp.v('e')), 'sent', 'sent');
select ok(exists (select 1 from email_outbox o join notifications n on n.id = o.notification_id
  where o.status = 'skipped' and n.org_id = pg_temp.v('org-a')), 'already read notifications are skipped');
create temp table e2 as select id from email_outbox where status = 'pending' limit 1; grant select on e2 to service_role;
set local role service_role;
select finish_email((select id from e2), 9::smallint, true);
reset role;
select is((select status from email_outbox where id = (select id from e2)), 'pending', 'a stale worker cannot report');
update email_outbox set attempts = 6 where id = (select id from e2);
select finish_email((select id from e2), 6::smallint, false, 'Refused');
select is((select status from email_outbox where id = (select id from e2)), 'failed', 'gives up after six attempts');

-- Join codes
set local role authenticated;
select pg_temp.login(4);
select throws_ok($$ select set_join_code(pg_temp.v('org-a'), true) $$, '42501', 'not_allowed', 'staff cannot open joining');
select throws_ok($$ select get_join_code(pg_temp.v('org-a')) $$, '42501', 'not_allowed', 'or read the code');
select throws_ok($$ select * from submit_join_request('x', 'A B', 'x@test.local') $$, '42501', null, 'join requests go through the server');
select pg_temp.login(1);
insert into t select 'code', set_join_code(pg_temp.v('org-a'), true);
reset role;
create temp table j as select * from submit_join_request((select lower(v) from t where k = 'code'), 'New Person', 'New@test.local');
select is((select org_name from j), 'Org A', 'a valid code starts a request');
select throws_ok($$ select * from submit_join_request('WRONGCODE2', 'A B', 'x@test.local') $$, '22023', 'join_code_invalid', 'a wrong code fails');
select is((select count(*)::int from submit_join_request((select v from t where k = 'code'), 'User 4', 'u4@test.local')), 0, 'an existing member gets no email');
set local role authenticated;
select is((select count(*)::int from list_join_requests(pg_temp.v('org-a'))), 0, 'unverified requests are not shown');
reset role;
select throws_ok($$ select verify_join_request('nope') $$, '22023', 'invite_invalid', 'a wrong link fails');
select lives_ok($$ select verify_join_request((select token from j)) $$, 'email verified');
select is((select count(*)::int from auth.users where email = 'new@test.local'), 0, 'no account exists before approval');
insert into t select 'jr', id::text from join_requests where email = 'new@test.local';
set local role authenticated;
select pg_temp.login(1);
select is((select join_requests from my_work(pg_temp.v('org-a'))), 1::bigint, 'the admin sees it waiting');
select pg_temp.login(3);
select throws_ok($$ select * from approve_join_request(pg_temp.v('org-a'), pg_temp.v('jr'), pg_temp.v('staff')) $$, '42501', 'not_allowed', 'others cannot approve');
select pg_temp.login(1);
select is((select email from approve_join_request(pg_temp.v('org-a'), pg_temp.v('jr'), pg_temp.v('staff'))), 'new@test.local', 'approval creates an invitation');
select throws_ok($$ select * from approve_join_request(pg_temp.v('org-a'), pg_temp.v('jr'), pg_temp.v('staff')) $$, 'P0002', 'not_found', 'only once');
select set_join_code(pg_temp.v('org-a'), false);
reset role;
select throws_ok($$ select * from submit_join_request((select v from t where k = 'code'), 'A B', 'y@test.local') $$, '22023', 'join_code_invalid', 'a disabled code stops working');
select * from finish();
rollback;
