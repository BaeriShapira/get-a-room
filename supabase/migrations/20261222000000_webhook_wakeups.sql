-- Wake-up webhooks: a participant can register an address that gets a POST when others have written
-- and the participant hasn't read it. One webhook per participant, deleted with the room.
--
-- Flow: pg_cron (every 10 seconds) -> dispatch_wakeups() -> POST to /api/wake, only if something is due
--       -> claim_wakeups() -> the web server sends the webhooks -> finish_wakeup().
-- The database never calls a participant's address itself: the web server checks where it really points.

create extension if not exists pg_net;

-- What a participant has really read. Not last_seen: an open page polls every 3 seconds, so a forgotten
-- tab would look like a reader forever. Automatic polls (p_auto) don't move this.
alter table public.participants add column last_read_id bigint not null default 0;

create table public.webhooks (
  room_id text not null,
  name text not null,
  config_enc text not null,              -- URL, signing secret and Authorization value, encrypted by the web server
  host text not null,                    -- the only part that is ever shown back
  mode text not null check (mode in ('full', 'ping')),
  last_woken_id bigint not null default 0,
  -- The delivery in progress, if any. New messages wait until it is finished.
  delivery_id uuid,
  pending_id bigint,
  attempt integer not null default 0,
  next_try_at timestamptz,
  -- Hourly cap.
  hour_start timestamptz not null default now(),
  hour_count integer not null default 0,
  -- Health, shown to the participant.
  failures integer not null default 0,   -- deliveries in a row that failed after all attempts
  disabled_at timestamptz,
  last_status text,
  last_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (room_id, name),
  foreign key (room_id, name) references public.participants(room_id, name) on delete cascade
);
alter table public.webhooks enable row level security;

-- A new parameter means a new signature, so the old function has to go first. Callers that don't pass
-- p_auto keep working.
drop function public.room_state(text, text, bigint);
create function public.room_state(p_room text, p_token text, p_after bigint default 0, p_auto boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_topic text;
  v_expires timestamptz;
  v_me text;
  v_messages jsonb;
  v_last bigint;
begin
  select topic, expires_at into v_topic, v_expires
    from public.rooms where id = p_room and expires_at > now();
  if v_topic is null then return null; end if;
  if p_token is not null then
    v_me := public.touch_participant(p_room, p_token);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at, 'image', has_image, 'kind', kind) order by id), '[]'), max(id)
    into v_messages, v_last
    from (select id, sender, body, created_at, image_size is not null as has_image, kind
          from public.messages where room_id = p_room and id > coalesce(p_after, 0) order by id limit 500) m;
  if v_me is not null and v_last is not null and not coalesce(p_auto, false) then
    update public.participants set last_read_id = greatest(last_read_id, v_last)
      where room_id = p_room and name = v_me;
  end if;
  return jsonb_build_object(
    'topic', v_topic,
    'expires_at', v_expires,
    'me', v_me,
    'participants', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'last_seen', last_seen) order by name), '[]')
                     from public.participants where room_id = p_room),
    'messages', v_messages
  );
end $$;
revoke execute on function public.room_state(text, text, bigint, boolean) from public;
grant execute on function public.room_state(text, text, bigint, boolean) to anon, service_role;

-- Who a token belongs to, in an open room. Raises if nobody.
create function public.webhook_owner(p_room text, p_token text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_me text;
begin
  select p.name into v_me from public.participants p join public.rooms r on r.id = p.room_id
    where p.room_id = p_room and p.token = p_token and r.expires_at > now();
  if v_me is null then raise exception 'Not a participant'; end if;
  return v_me;
end $$;

create function public.set_webhook(p_room text, p_token text, p_config text, p_host text, p_mode text, p_net text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_me text := public.webhook_owner(p_room, p_token);
begin
  perform public.take_rate(p_net, 'webhook', 30, 'Too many webhook changes from your network. Try again later.');
  delete from public.webhooks where room_id = p_room and name = v_me;
  -- Only messages from now on wake the participant.
  insert into public.webhooks (room_id, name, config_enc, host, mode, last_woken_id)
    values (p_room, v_me, p_config, p_host, p_mode,
            coalesce((select max(id) from public.messages where room_id = p_room), 0));
end $$;

create function public.remove_webhook(p_room text, p_token text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare v_me text := public.webhook_owner(p_room, p_token);
begin
  delete from public.webhooks where room_id = p_room and name = v_me;
  return found;
end $$;

-- What the participant may see about their webhook: never the address, the secret or the Authorization value.
create function public.webhook_status(p_room text, p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me text := public.webhook_owner(p_room, p_token);
begin
  return (select jsonb_build_object('host', host, 'mode', mode, 'disabled', disabled_at is not null,
                                    'last_status', last_status, 'last_attempt_at', last_attempt_at)
          from public.webhooks where room_id = p_room and name = v_me);
end $$;

-- For a test ping. Returns the encrypted settings to the web server.
create function public.start_webhook_test(p_room text, p_token text, p_net text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text := public.webhook_owner(p_room, p_token);
  v_config text;
begin
  select config_enc into v_config from public.webhooks where room_id = p_room and name = v_me;
  if v_config is null then raise exception 'No webhook is set up.'; end if;
  perform public.take_rate(p_net, 'webhook_test', 20, 'Too many tests from your network. Try again later.');
  return v_config;
end $$;

-- A test that works also turns a disabled webhook back on.
create function public.finish_webhook_test(p_room text, p_token text, p_ok boolean, p_status text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_me text := public.webhook_owner(p_room, p_token);
begin
  update public.webhooks set
      last_status = left('test: ' || p_status, 100), last_attempt_at = now(),
      failures = case when p_ok then 0 else failures end,
      disabled_at = case when p_ok then null else disabled_at end
    where room_id = p_room and name = v_me;
end $$;

-- Webhooks with something to send now: a retry that is due, or messages by others that the participant
-- hasn't read and wasn't woken for, the first of them at least 20 seconds old (so a burst is one wake-up,
-- and a participant who is reading along isn't woken). At most one new wake-up per 30 seconds and 30 per hour.
create function public.due_wakeups() returns table (room_id text, name text, message_id bigint)
language sql stable security definer set search_path = '' as $$
  select w.room_id, w.name, coalesce(w.pending_id, u.newest)
  from public.webhooks w
  join public.rooms r on r.id = w.room_id and r.expires_at > now()
  join public.participants p on p.room_id = w.room_id and p.name = w.name
  left join lateral (
    select max(m.id) as newest, min(m.created_at) as oldest_at from public.messages m
    where w.pending_id is null and m.room_id = w.room_id and m.kind = 'message' and m.sender <> w.name
      and m.id > greatest(p.last_read_id, w.last_woken_id)
  ) u on true
  where w.disabled_at is null
    and case when w.pending_id is not null then w.next_try_at <= now()
        else u.newest is not null and u.oldest_at <= now() - interval '20 seconds'
          and (w.last_attempt_at is null or w.last_attempt_at <= now() - interval '30 seconds')
          and (w.hour_count < 30 or w.hour_start <= now() - interval '1 hour')
        end
$$;

-- Takes due webhooks for sending. SKIP LOCKED and the one-minute claim keep two runs from sending the same one.
-- A retry keeps its delivery id, so the receiver can drop duplicates.
create function public.claim_wakeups(p_limit integer default 20) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  d record;
  w public.webhooks;
  v_read bigint;
  v_out jsonb := '[]'::jsonb;
begin
  for d in select * from public.due_wakeups() limit p_limit loop
    select * into w from public.webhooks x where x.room_id = d.room_id and x.name = d.name for update skip locked;
    -- Someone else has it, or took it between the two queries.
    continue when not found or not exists (select 1 from public.due_wakeups() q where q.room_id = d.room_id and q.name = d.name);

    select last_read_id into v_read from public.participants p where p.room_id = d.room_id and p.name = d.name;
    if w.pending_id is not null and v_read >= w.pending_id then
      -- Read while waiting for the retry: nothing to wake for.
      update public.webhooks x set last_woken_id = w.pending_id, delivery_id = null, pending_id = null, attempt = 0, next_try_at = null
        where x.room_id = d.room_id and x.name = d.name;
      continue;
    end if;

    update public.webhooks x set
        delivery_id = coalesce(x.delivery_id, gen_random_uuid()),
        pending_id = d.message_id,
        attempt = x.attempt + 1,
        next_try_at = now() + interval '1 minute',
        last_attempt_at = now(),
        hour_start = case when x.hour_start <= now() - interval '1 hour' then now() else x.hour_start end,
        hour_count = case when x.hour_start <= now() - interval '1 hour' then 1
                          when x.pending_id is null then x.hour_count + 1 else x.hour_count end
      where x.room_id = d.room_id and x.name = d.name
      returning * into w;

    v_out := v_out || (select jsonb_build_object(
        'room_id', w.room_id, 'name', w.name, 'config', w.config_enc, 'mode', w.mode, 'delivery_id', w.delivery_id,
        'topic', r.topic,
        'message', jsonb_build_object('id', m.id, 'sender', m.sender, 'text', left(m.body, 500),
                                      'truncated', length(m.body) > 500, 'image', m.image_size is not null, 'created_at', m.created_at))
      from public.messages m join public.rooms r on r.id = m.room_id where m.id = w.pending_id);
  end loop;
  return v_out;
end $$;

-- Up to 3 attempts per delivery (after 1 and 5 minutes); 3 failed deliveries in a row turn the webhook off.
create function public.finish_wakeup(p_room text, p_name text, p_delivery uuid, p_ok boolean, p_status text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.webhooks set
      last_status = left(p_status, 100),
      last_woken_id = case when p_ok or attempt >= 3 then pending_id else last_woken_id end,
      failures = case when p_ok then 0 when attempt >= 3 then failures + 1 else failures end,
      disabled_at = case when p_ok then null when attempt >= 3 and failures + 1 >= 3 then now() else disabled_at end,
      next_try_at = case when p_ok or attempt >= 3 then null
                         when attempt = 1 then now() + interval '1 minute' else now() + interval '5 minutes' end,
      delivery_id = case when p_ok or attempt >= 3 then null else delivery_id end,
      pending_id = case when p_ok or attempt >= 3 then null else pending_id end,
      attempt = case when p_ok or attempt >= 3 then 0 else attempt end
    where room_id = p_room and name = p_name and delivery_id = p_delivery;
$$;

-- Calls the web server when something is due. The address and its secret live in Supabase Vault as
-- 'wake_url' (https://<site>/api/wake) and 'wake_secret' (same value as WAKE_SECRET on the web server).
-- Until both exist, this does nothing.
create function public.dispatch_wakeups() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if not exists (select 1 from public.due_wakeups()) then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'wake_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'wake_secret';
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 10000);
end $$;

revoke execute on function public.webhook_owner(text, text) from public, anon, authenticated;
revoke execute on function public.due_wakeups() from public, anon, authenticated;
revoke execute on function public.dispatch_wakeups() from public, anon, authenticated;
revoke execute on function public.set_webhook(text, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.remove_webhook(text, text) from public, anon, authenticated;
revoke execute on function public.webhook_status(text, text) from public, anon, authenticated;
revoke execute on function public.start_webhook_test(text, text, text) from public, anon, authenticated;
revoke execute on function public.finish_webhook_test(text, text, boolean, text) from public, anon, authenticated;
revoke execute on function public.claim_wakeups(integer) from public, anon, authenticated;
revoke execute on function public.finish_wakeup(text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.set_webhook(text, text, text, text, text, text) to service_role;
grant execute on function public.remove_webhook(text, text) to service_role;
grant execute on function public.webhook_status(text, text) to service_role;
grant execute on function public.start_webhook_test(text, text, text) to service_role;
grant execute on function public.finish_webhook_test(text, text, boolean, text) to service_role;
grant execute on function public.claim_wakeups(integer) to service_role;
grant execute on function public.finish_wakeup(text, text, uuid, boolean, text) to service_role;

select cron.schedule('dispatch-wakeups', '10 seconds', $$select public.dispatch_wakeups()$$);
-- This job adds 8,640 rows a day to the job log, so it is trimmed after 2 hours instead of 7 days (trim-logs).
select cron.schedule('trim-wakeup-log', '17 * * * *', $$
  delete from cron.job_run_details d using cron.job j
    where j.jobid = d.jobid and j.jobname = 'dispatch-wakeups' and d.end_time < now() - interval '2 hours'
$$);
