-- Times the database calls behind the busiest pages, as each kind of user, on the load-test data.
set client_min_messages = warning;
create temp table timings (who text, call text, ms numeric);
grant all on timings to authenticated;

create or replace function pg_temp.time_it(p_who text, p_email text, p_call text, p_sql text, p_runs int default 20)
returns void language plpgsql as $$
declare v_user uuid := (select id from auth.users where email = p_email); t timestamptz; i int;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  for i in 1..p_runs loop
    t := clock_timestamp();
    execute p_sql;
    insert into timings values (p_who, p_call, extract(epoch from clock_timestamp() - t) * 1000);
  end loop;
  reset role;
end $$;

do $$
declare v_org text := (select id::text from public.organisations where slug = 'load-test');
  v_report text := (select r.id::text from public.reports r join public.organisations o on o.id = r.org_id
    where o.slug = 'load-test' and r.department_id = (select dm.department_id from public.department_members dm
      join public.memberships m on m.id = dm.membership_id join auth.users u on u.id = m.user_id
      where u.email = 'load4@test.local') order by (select count(*) from public.expense_lines e where e.report_id = r.id) desc limit 1);
  v_request text := (select q.id::text from public.requests q join public.organisations o on o.id = q.org_id where o.slug = 'load-test' limit 1);
  p record;
begin
  for p in select * from (values ('staff', 'load20@test.local'), ('head', 'load4@test.local'),
    ('finance', 'load2@test.local'), ('admin', 'load1@test.local')) as x (who, email) loop
    perform pg_temp.time_it(p.who, p.email, 'dashboard counts', format('select my_work(%L)', v_org));
    perform pg_temp.time_it(p.who, p.email, 'my requests', format('select count(*) from list_requests(%L, ''mine'')', v_org));
    perform pg_temp.time_it(p.who, p.email, 'my expenses', format('select count(*) from list_expenses(%L, ''mine'')', v_org));
    perform pg_temp.time_it(p.who, p.email, 'notifications', format('select count(*) from list_notifications(%L)', v_org));
    if p.who <> 'staff' then
      perform pg_temp.time_it(p.who, p.email, 'all requests', format('select count(*) from list_requests(%L, ''all'')', v_org));
      perform pg_temp.time_it(p.who, p.email, 'all expenses', format('select count(*) from list_expenses(%L, ''all'')', v_org));
      perform pg_temp.time_it(p.who, p.email, 'reports list', format('select count(*) from list_reports(%L)', v_org));
      perform pg_temp.time_it(p.who, p.email, 'spending, 12 months', format('select count(*) from spending_summary(%L, 12)', v_org));
    end if;
    if p.who in ('finance', 'head') then
      perform pg_temp.time_it(p.who, p.email, 'biggest report', format('select get_report(%L)', v_report), 10);
    end if;
    if p.who = 'finance' then
      perform pg_temp.time_it(p.who, p.email, 'payments due', format('select count(*) from list_payable(%L)', v_org));
      perform pg_temp.time_it(p.who, p.email, 'payment history', format('select count(*) from list_payments(%L)', v_org));
      perform pg_temp.time_it(p.who, p.email, 'request detail', format('select get_request(%L)', v_request));
    end if;
    if p.who = 'head' then
      perform pg_temp.time_it(p.who, p.email, 'approvals inbox', format('select count(*) from list_requests(%L, ''approvals'')', v_org));
      perform pg_temp.time_it(p.who, p.email, 'expense inbox', format('select count(*) from list_expenses(%L, ''inbox'')', v_org));
    end if;
  end loop;
end $$;

select who, call, round(avg(ms), 1) as avg_ms,
  round((percentile_cont(0.95) within group (order by ms))::numeric, 1) as p95_ms
from timings group by who, call order by max(ms) desc;
