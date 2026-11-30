begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select * from no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role)
select ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'r' || n || '@test.local', now(), 'authenticated', 'authenticated'
from generate_series(1, 2) n;
create function pg_temp.login(p_n int, p_aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
    'role', 'authenticated', 'aal', p_aal)::text, true);
end $$;
grant execute on function pg_temp.login(int, text) to authenticated;
create temp table codes as select array['AAAAA-22222', 'BBBBB-33333', 'CCCCC-44444', 'DDDDD-55555', 'EEEEE-66666',
  'FFFFF-77777', 'GGGGG-88888', 'HHHHH-99999', 'JJJJJ-22223', 'KKKKK-33334'] as c;
grant select on codes to authenticated;
set local role authenticated;

select pg_temp.login(1, 'aal1');
select throws_ok($$ select create_recovery_codes((select c from codes)) $$, '42501', 'mfa_required', 'codes need a verified session');
select pg_temp.login(1, 'aal2');
select throws_ok($$ select create_recovery_codes(array['AAAAA-22222']) $$, '22023', 'invalid_codes', 'always ten');
select lives_ok($$ select create_recovery_codes((select c from codes)) $$, 'ten codes are saved');
select is(recovery_codes_left(), 10, 'all unused');
select pg_temp.login(2, 'aal1');
select is(recovery_codes_left(), 0, 'nobody else sees them');
select ok(not use_recovery_code('AAAAA-22222'), 'another person cannot use them');

select pg_temp.login(1, 'aal1');
select ok(not use_recovery_code('ZZZZZ-22222'), 'a wrong code fails');
select ok(use_recovery_code('bbbbb33333'), 'a right code works, without the dash or capitals');
select is(recovery_codes_left(), 0, 'and spends the whole set, since the authenticator is reset');
select ok(not use_recovery_code('CCCCC-44444'), 'so no code works twice');
select ok(not use_recovery_code('x'), 'third wrong try');
select ok(not use_recovery_code('x'), 'fourth wrong try');
select ok(not use_recovery_code('x'), 'fifth wrong try');
select throws_ok($$ select use_recovery_code('AAAAA-22222') $$, '42501', 'too_many_attempts', 'then it waits');
reset role;
select is((select count(*)::int from app.recovery_codes where code_hash like 'AAAAA%'), 0, 'only hashes are stored');
select is((select count(*)::int from audit_logs where action = 'mfa.recovery_code_used'
  and actor_user_id = '00000000-0000-0000-0000-000000000001'), 1, 'use is audited');
select * from finish();
rollback;
