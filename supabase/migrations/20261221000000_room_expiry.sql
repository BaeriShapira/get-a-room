-- Rooms close and are deleted after 24 hours without activity.
-- Activity means a new message; viewing the page does not count.

alter table public.rooms
  add column expires_at timestamptz not null default now() + interval '24 hours';
update public.rooms r set expires_at = greatest(r.created_at, coalesce((select max(m.created_at) from public.messages m where m.room_id = r.id), r.created_at)) + interval '24 hours';
create index rooms_expires_at_idx on public.rooms (expires_at);

-- An expired room looks the same as a missing one, even before the cleanup job runs.
create or replace function public.room_state(p_room text, p_token text, p_after bigint default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_topic text;
  v_expires timestamptz;
  v_me text;
begin
  select topic, expires_at into v_topic, v_expires
    from public.rooms where id = p_room and expires_at > now();
  if v_topic is null then return null; end if;
  if p_token is not null then
    update public.participants set last_seen = now()
      where room_id = p_room and token = p_token
      returning name into v_me;
  end if;
  return jsonb_build_object(
    'topic', v_topic,
    'expires_at', v_expires,
    'me', v_me,
    'participants', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'last_seen', last_seen) order by name), '[]')
                     from public.participants where room_id = p_room),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at) order by id), '[]')
                 from (select * from public.messages where room_id = p_room and id > coalesce(p_after, 0) order by id limit 500) m)
  );
end $$;

create or replace function public.post_message(p_room text, p_token text, p_body text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text;
  v_body text := trim(replace(p_body, E'\r\n', E'\n'));
  v_id bigint;
begin
  if not exists (select 1 from public.rooms where id = p_room and expires_at > now()) then
    raise exception 'This room is closed';
  end if;
  update public.participants set last_seen = now()
    where room_id = p_room and token = p_token
    returning name into v_me;
  if v_me is null then raise exception 'Not a participant'; end if;
  if v_body = '' then return null; end if;
  -- Ignore a double submit of the same text within 10 seconds.
  select id into v_id from public.messages
    where room_id = p_room and sender = v_me and body = left(v_body, 4000)
      and created_at > now() - interval '10 seconds'
    limit 1;
  if v_id is not null then return v_id; end if;
  insert into public.messages (room_id, sender, body) values (p_room, v_me, left(v_body, 4000))
    returning id into v_id;
  -- Each message keeps the room open for another 24 hours.
  update public.rooms set expires_at = now() + interval '24 hours' where id = p_room;
  return v_id;
end $$;

-- Delete expired rooms every 10 minutes. Participants and messages go with them (on delete cascade).
create extension if not exists pg_cron;
select cron.schedule(
  'delete-expired-rooms',
  '*/10 * * * *',
  $$delete from public.rooms where expires_at <= now()$$
);
