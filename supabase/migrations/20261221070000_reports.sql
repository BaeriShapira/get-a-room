-- Reports of abusive content, and the admin tools to act on them.
-- Anyone can report a shared conversation or a room (through the server, which adds a keyed hash
-- of the network, never the raw IP). Only the server, with the secret key, can call any of these.

create table public.reports (
  id bigint generated always as identity primary key,
  target_kind text not null check (target_kind in ('share', 'room')),
  target_id text not null,
  reason text not null check (reason in ('offensive', 'personal', 'illegal', 'spam', 'other')),
  details text not null default '' check (length(details) <= 1000),
  reporter text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text
);
create index reports_open_idx on public.reports (created_at desc) where resolved_at is null;
create index reports_reporter_idx on public.reports (reporter, created_at);
alter table public.reports enable row level security;

create function public.report_content(p_kind text, p_target text, p_reason text, p_details text, p_reporter text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_kind = 'share' then
    if not exists (select 1 from public.shares where id = p_target and expires_at > now()) then
      raise exception 'This page no longer exists.';
    end if;
  elsif p_kind = 'room' then
    if not exists (select 1 from public.rooms where id = p_target and expires_at > now()) then
      raise exception 'This page no longer exists.';
    end if;
  else
    raise exception 'This page no longer exists.';
  end if;
  if p_reason not in ('offensive', 'personal', 'illegal', 'spam', 'other') then
    raise exception 'Choose a reason.';
  end if;

  perform pg_advisory_xact_lock(hashtext('report_content'));
  if (select count(*) from public.reports where reporter = p_reporter and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many reports from your network. Try again later.';
  end if;
  if (select count(*) from public.reports where created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Too many reports right now. Try again later.';
  end if;

  insert into public.reports (target_kind, target_id, reason, details, reporter)
  values (p_kind, p_target, p_reason, left(coalesce(p_details, ''), 1000), p_reporter);
end $$;

-- Open reports, newest first, with whether the reported page still exists.
create function public.admin_reports() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc), '[]')
  from (
    select r.id, r.target_kind, r.target_id, r.reason, r.details, r.created_at,
      case when r.target_kind = 'share'
        then exists (select 1 from public.shares s where s.id = r.target_id and s.expires_at > now())
        else exists (select 1 from public.rooms x where x.id = r.target_id and x.expires_at > now())
      end as live
    from public.reports r
    where r.resolved_at is null
    order by r.created_at desc
    limit 200
  ) r;
$$;

-- Numbers for the admin page: what is live, and how full the database is (free plan: 500 MB).
create function public.admin_stats() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'rooms', (select count(*) from public.rooms where expires_at > now()),
    'rooms_today', (select count(*) from public.rooms where created_at > now() - interval '24 hours'),
    'shares', (select count(*) from public.shares where expires_at > now()),
    'open_reports', (select count(*) from public.reports where resolved_at is null),
    'db_bytes', pg_database_size(current_database())
  );
$$;

-- Deletes a shared conversation or a whole room (messages and images go with it) and closes its reports.
create function public.admin_remove(p_kind text, p_target text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_found boolean;
begin
  if p_kind = 'share' then
    delete from public.shares where id = p_target;
  elsif p_kind = 'room' then
    delete from public.rooms where id = p_target;
  else
    return false;
  end if;
  v_found := found;
  update public.reports set resolved_at = now(), resolution = 'removed'
    where target_kind = p_kind and target_id = p_target and resolved_at is null;
  return v_found;
end $$;

create function public.admin_dismiss(p_report bigint) returns void
language sql volatile security definer set search_path = '' as $$
  update public.reports set resolved_at = now(), resolution = 'dismissed' where id = p_report and resolved_at is null;
$$;

revoke execute on function public.report_content(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.admin_reports() from public, anon, authenticated;
revoke execute on function public.admin_stats() from public, anon, authenticated;
revoke execute on function public.admin_remove(text, text) from public, anon, authenticated;
revoke execute on function public.admin_dismiss(bigint) from public, anon, authenticated;
grant execute on function public.report_content(text, text, text, text, text) to service_role;
grant execute on function public.admin_reports() to service_role;
grant execute on function public.admin_stats() to service_role;
grant execute on function public.admin_remove(text, text) to service_role;
grant execute on function public.admin_dismiss(bigint) to service_role;

-- Reports are kept 90 days.
select cron.schedule('delete-old-reports', '43 3 * * *', $$delete from public.reports where created_at < now() - interval '90 days'$$);
