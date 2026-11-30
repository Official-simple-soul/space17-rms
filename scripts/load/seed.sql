-- Load-test data: one organisation, 250 people in 10 departments and a year of requests and expenses,
-- made through the same database functions the app uses. Run only against the disposable test stack.
set client_min_messages = warning;

create or replace function pg_temp.act(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::text, false);
end $$;

do $$
declare
  v_org uuid; v_dept uuid[]; v_cat uuid[]; v_user uuid; v_member uuid; v_head uuid[]; i int; k int; d int;
  v_exp uuid; v_req jsonb; v_lock int; v_today date := (now() at time zone 'Africa/Lagos')::date;
begin
  insert into public.organisations (name, slug, status) values ('Load Test', 'load-test', 'active') returning id into v_org;
  perform app.seed_roles(v_org);
  insert into public.departments (org_id, name, code, created_at)
  select v_org, 'Department ' || n, 'D' || lpad(n::text, 2, '0'), now() - interval '2 years' from generate_series(1, 10) n;
  select array_agg(id order by code) into v_dept from public.departments where org_id = v_org;
  insert into public.categories (org_id, name) select v_org, 'Category ' || n from generate_series(1, 12) n;
  select array_agg(id order by name) into v_cat from public.categories where org_id = v_org;

  insert into auth.users (id, email, email_confirmed_at, aud, role, raw_user_meta_data)
  select gen_random_uuid(), 'load' || n || '@test.local', now(), 'authenticated', 'authenticated',
    jsonb_build_object('full_name', 'Person ' || n) from generate_series(1, 250) n;
  insert into public.memberships (org_id, user_id)
  select v_org, id from auth.users where email like 'load%@test.local';

  -- 1 admin, 2 finance, a head for each department, everyone else staff.
  for i in 1..250 loop
    select m.id into v_member from public.memberships m join auth.users u on u.id = m.user_id
    where m.org_id = v_org and u.email = 'load' || i || '@test.local';
    d := ((i - 1) % 10) + 1;
    insert into public.department_members (org_id, department_id, membership_id) values (v_org, v_dept[d], v_member);
    insert into public.membership_roles (org_id, membership_id, role_id, department_id)
    select v_org, v_member, r.id, case when i between 4 and 13 then v_dept[d] end
    from public.roles r where r.org_id = v_org and r.system_key =
      case when i = 1 then 'admin' when i in (2, 3) then 'finance' when i between 4 and 13 then 'hod' else 'staff' end;
  end loop;
  select array_agg(u.id order by u.email) into v_head from auth.users u
  where u.email in (select 'load' || n || '@test.local' from generate_series(4, 13) n);
end $$;

-- A year of activity for each staff member: a request and three expenses a month.
do $$
declare v_org uuid := (select id from public.organisations where slug = 'load-test');
  r record; k int; v_id uuid; v_req jsonb; v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_dept uuid; v_cat uuid; v_head uuid;
begin
  for r in select u.id as user_id, dm.department_id, row_number() over (order by u.email) as n
    from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = v_org
    join public.department_members dm on dm.membership_id = m.id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles ro on ro.id = mr.role_id and ro.system_key = 'staff' loop
    perform pg_temp.act(r.user_id);
    for k in 0..35 loop
      v_cat := (select id from public.categories where org_id = v_org order by name offset (k % 12) limit 1);
      v_id := (public.save_expense(v_org, null, v_cat, r.department_id, null, v_today - k * 10, 'Supplies for the week ' || k,
        'Market seller ' || (k % 7), null, null, case when k % 4 = 0 then 'personal' else 'department' end, true,
        'The seller gives no receipts', jsonb_build_array(jsonb_build_object('description', 'Item ' || k, 'quantity', 1 + k % 3,
        'unit_price_minor', 50000 + (r.n * 137 + k * 911) % 400000)), null) ->> 'id')::uuid;
      perform public.submit_expense(v_id, 1);
    end loop;
    for k in 0..11 loop
      v_cat := (select id from public.categories where org_id = v_org order by name offset (k % 12) limit 1);
      v_req := public.save_request(v_org, null, r.department_id, v_cat, 'Request ' || k, 'Needed for the programme',
        v_today + 7, 'Any seller', jsonb_build_array(jsonb_build_object('description', 'Thing ' || k, 'quantity', 2,
        'unit_price_minor', 75000)), null, p_provision => 'money');
      perform public.submit_request((v_req ->> 'id')::uuid, (v_req ->> 'version')::int);
    end loop;
  end loop;

  -- Heads accept every expense and approve half the requests.
  for r in select distinct u.id as user_id, mr.department_id from auth.users u
    join public.memberships m on m.user_id = u.id and m.org_id = v_org
    join public.membership_roles mr on mr.membership_id = m.id join public.roles ro on ro.id = mr.role_id and ro.system_key = 'hod' loop
    perform pg_temp.act(r.user_id);
    perform public.decide_expense(e.id, e.lock_version, 'accept', null)
    from public.expense_lines e where e.department_id = r.department_id and e.status = 'submitted';
    perform public.decide_request((public.get_request(q.id) ->> 'active_step')::uuid, q.lock_version, 'approve', null)
    from public.requests q
    where q.department_id = r.department_id and q.status = 'pending' and right(q.number, 1) in ('0', '2', '4', '6', '8');
  end loop;
end $$;

select (select count(*) from public.memberships m join public.organisations o on o.id = m.org_id where o.slug = 'load-test') as people,
  (select count(*) from public.expense_lines e join public.organisations o on o.id = e.org_id where o.slug = 'load-test') as expenses,
  (select count(*) from public.requests q join public.organisations o on o.id = q.org_id where o.slug = 'load-test') as requests,
  (select count(*) from public.reports p join public.organisations o on o.id = p.org_id where o.slug = 'load-test') as reports;
