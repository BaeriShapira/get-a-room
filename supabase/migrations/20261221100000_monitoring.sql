-- Monitoring: server errors, the state of the scheduled jobs, and one health summary for an uptime checker.

-- Server errors from the web functions (message and where; never tokens or request bodies). Kept 14 days.
create table public.app_errors (
  id bigint generated always as identity primary key,
  place text not null check (length(place) <= 100),
  message text not null check (length(message) <= 500),
  created_at timestamptz not null default now()
);
create index app_errors_created_idx on public.app_errors (created_at desc);
alter table public.app_errors enable row level security;

create function public.log_error(p_place text, p_message text) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.app_errors (place, message) values (left(coalesce(p_place, '?'), 100), left(coalesce(p_message, '?'), 500));
$$;

-- Each scheduled job: its schedule, last success, failures in the last 24 hours, and whether it is late.
-- "Late" means no success for longer than a job of that schedule should ever take.
create function public.admin_jobs() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(j) order by j.jobname), '[]') from (
    select j.jobname, j.schedule, j.active,
      max(d.end_time) filter (where d.status = 'succeeded') as last_ok,
      count(*) filter (where d.status = 'failed' and d.start_time > now() - interval '24 hours') as failed_24h,
      (select left(d2.return_message, 200) from cron.job_run_details d2
        where d2.jobid = j.jobid and d2.status = 'failed' order by d2.start_time desc limit 1) as last_error,
      case
        when not j.active then true
        when j.schedule = '* * * * *' then coalesce(max(d.end_time) filter (where d.status = 'succeeded'), 'epoch') < now() - interval '5 minutes'
        when j.schedule like '*/10 %' then coalesce(max(d.end_time) filter (where d.status = 'succeeded'), 'epoch') < now() - interval '30 minutes'
        when j.schedule ~ '^\d+ \* \* \* \*$' then coalesce(max(d.end_time) filter (where d.status = 'succeeded'), 'epoch') < now() - interval '150 minutes'
        else false -- daily jobs: watched through failures only
      end as late
    from cron.job j
    left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > now() - interval '3 days'
    group by j.jobid, j.jobname, j.schedule, j.active
  ) j;
$$;

create function public.admin_errors() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'last_24h', (select count(*) from public.app_errors where created_at > now() - interval '24 hours'),
    'recent', (select coalesce(jsonb_agg(to_jsonb(e) order by e.created_at desc), '[]') from (
      select place, message, created_at from public.app_errors order by created_at desc limit 20) e)
  );
$$;

-- One summary for /health. Unhealthy when: a job is late or failed in the last hour, the database is
-- over 80% of the free plan's 500 MB, or there were more than 20 server errors in the last hour.
create function public.health() returns jsonb
language sql stable security definer set search_path = '' as $$
  with jobs as (select jsonb_array_elements(public.admin_jobs()) as j),
  checks as (
    select
      not exists (
        select 1 from jobs where (j->>'late')::boolean
          or exists (select 1 from cron.job_run_details d join cron.job c on c.jobid = d.jobid
                     where c.jobname = j->>'jobname' and d.status = 'failed' and d.start_time > now() - interval '1 hour')
      ) as jobs_ok,
      pg_database_size(current_database()) < 400 * 1024 * 1024 as storage_ok,
      (select count(*) from public.app_errors where created_at > now() - interval '1 hour') <= 20 as errors_ok
  )
  select jsonb_build_object('ok', jobs_ok and storage_ok and errors_ok, 'jobs', jobs_ok, 'storage', storage_ok, 'errors', errors_ok)
  from checks;
$$;

revoke execute on function public.log_error(text, text) from public, anon, authenticated;
revoke execute on function public.admin_jobs() from public, anon, authenticated;
revoke execute on function public.admin_errors() from public, anon, authenticated;
revoke execute on function public.health() from public, anon, authenticated;
grant execute on function public.log_error(text, text) to service_role;
grant execute on function public.admin_jobs() to service_role;
grant execute on function public.admin_errors() to service_role;
grant execute on function public.health() to service_role;

-- Housekeeping: the job log grows by ~1,500 rows a day (mark-departures runs every minute).
select cron.schedule('trim-logs', '27 4 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  delete from public.app_errors where created_at < now() - interval '14 days'
$$);
