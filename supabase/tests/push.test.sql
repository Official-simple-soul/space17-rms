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
    'role', 'authenticated', 'aal', 'aal1')::text, true);
end $$;
grant execute on function pg_temp.login(int) to authenticated;
create temp table t (k text primary key, v text); grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
grant execute on function pg_temp.v(text) to authenticated;

-- 1 and 2 are staff in Org A; 3 has no device.
insert into organisations (name, slug) values ('Org A', 'org-a');
insert into t select slug, id::text from organisations where slug = 'org-a';
select app.seed_roles(pg_temp.v('org-a'));
insert into memberships (org_id, user_id) select pg_temp.v('org-a'), ('00000000-0000-0000-0000-00000000000' || n)::uuid
  from generate_series(1, 3) n;
insert into t select 'm' || right(user_id::text, 1), id::text from memberships where org_id = pg_temp.v('org-a');

set local role authenticated;
select pg_temp.login(1);
select throws_ok($$ select * from push_subscriptions $$, '42501', null, 'devices cannot be read directly');
select throws_ok($$ select save_push_subscription('http://push.example/x', repeat('k', 30), repeat('a', 16)) $$,
  '23514', null, 'only secure push addresses are accepted');
select lives_ok($$ select save_push_subscription('https://push.example/phone', repeat('k', 30), repeat('a', 16), 'iPhone') $$,
  'a person turns push on for their phone');
select lives_ok($$ select save_push_subscription('https://push.example/phone', repeat('n', 30), repeat('b', 16), 'iPhone') $$,
  'saving the same device again just updates it');
select throws_ok($$ select claim_pushes(10) $$, '42501', null, 'people cannot read the push queue');
select throws_ok($$ select push_device('00000000-0000-0000-0000-000000000001', 'https://push.example/phone') $$, '42501', null,
  'nor read device keys');

reset role;
select is((select count(*)::int from push_subscriptions where endpoint like 'https://push.example/%'), 1, 'one device is stored');
select is((select p256dh from push_subscriptions where endpoint = 'https://push.example/phone'), repeat('n', 30), 'with its newest keys');

-- Notifications reach the outbox only for people with a device. (Nobody is notified about their own action.)
select pg_temp.login(3);
select app.notify(pg_temp.v('org-a'), array[pg_temp.v('m1'), pg_temp.v('m3')], 'request_reminder', null,
  '{"title": "Paper", "requester": "User 2"}'::jsonb);
select is((select count(*)::int from push_outbox), 1, 'only the person with a device is queued');

set local role service_role;
select is((select jsonb_array_length(devices) from claim_pushes(10)), 1, 'a sender gets the message with its devices');
select is((select count(*)::int from claim_pushes(10)), 0, 'and it is not handed out twice');
reset role;
select is((select attempts from push_outbox), 1::smallint, 'the claim is counted');

-- A device the push service reports gone is forgotten.
set local role service_role;
select finish_push((select id from push_outbox), 1::smallint, true, null, '{}', array['https://push.example/phone']);
reset role;
select is((select status from push_outbox), 'sent', 'the message is done');
select is((select count(*)::int from push_subscriptions where endpoint like 'https://push.example/%'), 0, 'and the gone device is removed');

-- A device used by someone new moves to them; others cannot remove it.
set local role authenticated;
select pg_temp.login(1);
select save_push_subscription('https://push.example/shared', repeat('k', 30), repeat('a', 16));
select pg_temp.login(2);
select save_push_subscription('https://push.example/shared', repeat('k', 30), repeat('a', 16));
select pg_temp.login(1);
select remove_push_subscription('https://push.example/shared');
reset role;
select is((select user_id from push_subscriptions where endpoint = 'https://push.example/shared'),
  '00000000-0000-0000-0000-000000000002'::uuid, 'a shared device belongs to whoever signed in last');

-- Read notifications are not pushed.
select app.notify(pg_temp.v('org-a'), array[pg_temp.v('m2')], 'request_reminder', null, '{"title": "Ink"}'::jsonb);
update notifications set read_at = now() where membership_id = pg_temp.v('m2');
set local role service_role;
select is((select count(*)::int from claim_pushes(10)), 0, 'nothing is pushed once already read');
reset role;
select is((select status from push_outbox o join notifications n on n.id = o.notification_id
  where n.membership_id = pg_temp.v('m2')), 'skipped', 'it is skipped instead');

set local role authenticated;
select pg_temp.login(2);
select remove_push_subscription('https://push.example/shared');
reset role;
select is((select count(*)::int from push_subscriptions where endpoint like 'https://push.example/%'), 0, 'the owner can turn it off');

select * from finish();
rollback;
