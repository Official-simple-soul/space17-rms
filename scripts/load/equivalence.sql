-- For every load-test person: the fast lists must match the original row-by-row rules exactly.
set client_min_messages = warning;
create temp table diffs (email text, what text, fast bigint, slow bigint);
grant all on diffs to authenticated;
do $$
declare u record; v_org uuid := (select id from public.organisations where slug = 'load-test'); f bigint; s bigint; v_me uuid;
begin
  for u in select id, email from auth.users where email like 'load%@test.local' loop
    perform set_config('request.jwt.claims', json_build_object('sub', u.id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    v_me := app.membership_id(v_org);
    f := coalesce((select max(total) from public.list_requests(v_org, 'all', p_limit => 1)), 0);
    s := (select count(*) from public.requests r where r.org_id = v_org and r.status <> 'draft' and app.can_view_request(r));
    if f <> s then insert into diffs values (u.email, 'requests', f, s); end if;
    f := coalesce((select max(total) from public.list_requests(v_org, 'inbox', p_limit => 1)), 0);
    s := (select count(*) from public.approval_steps st where st.org_id = v_org and st.status = 'active' and app.can_act(st.id, v_me));
    if f <> s then insert into diffs values (u.email, 'inbox', f, s); end if;
    f := coalesce((select max(total) from public.list_expenses(v_org, 'all', p_limit => 1)), 0);
    s := (select count(*) from public.expense_lines e where e.org_id = v_org and e.submitted_at is not null and app.can_view_expense(e));
    if f <> s then insert into diffs values (u.email, 'expenses', f, s); end if;
  end loop;
end $$;
select count(*) as mismatches from diffs;
select * from diffs limit 10;
