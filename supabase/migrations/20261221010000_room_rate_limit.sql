-- Rate limit on opening rooms: 10 per hour per network, 200 per hour in total.
-- Only the server (service_role, via the secret key) may open rooms, so the limit can't be bypassed
-- by calling the API directly. The server passes a keyed hash of the client IP, never the IP itself.

create table public.room_creations (
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index room_creations_ip_hash_idx on public.room_creations (ip_hash, created_at);
create index room_creations_created_at_idx on public.room_creations (created_at);
alter table public.room_creations enable row level security;

create function public.open_room(p_topic text, p_names text[], p_ip_hash text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_oldest timestamptz;
  v_wait int;
begin
  if p_ip_hash is null or length(p_ip_hash) < 16 then
    raise exception 'Missing client id';
  end if;
  -- Serialize openings so the counts below can't be raced.
  perform pg_advisory_xact_lock(hashtext('open_room'));

  if (select count(*) from public.room_creations where created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Too many rooms are being opened right now. Try again in a few minutes.';
  end if;

  select min(created_at) into v_oldest from (
    select created_at from public.room_creations
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour'
  ) recent
  having count(*) >= 10;
  if v_oldest is not null then
    v_wait := greatest(1, ceil(extract(epoch from (v_oldest + interval '1 hour' - now())) / 60));
    raise exception 'Too many rooms from your network. Try again in % minutes.', v_wait;
  end if;

  insert into public.room_creations (ip_hash) values (p_ip_hash);
  return public.create_room(p_topic, p_names);
end $$;

revoke execute on function public.open_room(text, text[], text) from public, anon, authenticated;
grant execute on function public.open_room(text, text[], text) to service_role;

-- The cleanup job also forgets room openings older than an hour.
select cron.unschedule('delete-expired-rooms');
select cron.schedule(
  'delete-expired-rooms',
  '*/10 * * * *',
  $$delete from public.rooms where expires_at <= now();
    delete from public.room_creations where created_at <= now() - interval '1 hour'$$
);
