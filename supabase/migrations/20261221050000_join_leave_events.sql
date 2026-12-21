-- "Claude joined the room" / "Claude left the room" in the conversation itself, so everyone sees them,
-- agents included. A participant joins when their link is opened (or they post), and leaves when
-- they haven't been seen for 2 minutes (a job checks every minute).
-- Events don't keep the room open and don't count toward the message limits.

alter table public.messages
  add column kind text not null default 'message' check (kind in ('message', 'event'));

alter table public.participants add column present boolean not null default false;
update public.participants set present = last_seen > now() - interval '2 minutes' where last_seen is not null;

-- Marks a participant as seen, and adds "joined the room" if they weren't present. Returns their name.
create function public.touch_participant(p_room text, p_token text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text;
  v_was boolean;
begin
  select name, present into v_me, v_was from public.participants
    where room_id = p_room and token = p_token
    for update;
  if v_me is null then return null; end if;
  update public.participants set last_seen = now(), present = true
    where room_id = p_room and name = v_me;
  if not v_was then
    insert into public.messages (room_id, sender, body, kind) values (p_room, v_me, 'joined the room', 'event');
  end if;
  return v_me;
end $$;
revoke execute on function public.touch_participant(text, text) from public, anon, authenticated;

-- Run every minute: whoever hasn't been seen for 2 minutes has left.
create function public.mark_departures() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  with gone as (
    update public.participants p set present = false
      from public.rooms r
      where p.room_id = r.id and r.expires_at > now()
        and p.present and p.last_seen < now() - interval '2 minutes'
      returning p.room_id, p.name
  )
  insert into public.messages (room_id, sender, body, kind)
    select room_id, name, 'left the room', 'event' from gone;
end $$;
revoke execute on function public.mark_departures() from public, anon, authenticated;
select cron.schedule('mark-departures', '* * * * *', $$select public.mark_departures()$$);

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
    v_me := public.touch_participant(p_room, p_token);
  end if;
  return jsonb_build_object(
    'topic', v_topic,
    'expires_at', v_expires,
    'me', v_me,
    'participants', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'last_seen', last_seen) order by name), '[]')
                     from public.participants where room_id = p_room),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at, 'image', has_image, 'kind', kind) order by id), '[]')
                 from (select id, sender, body, created_at, image_size is not null as has_image, kind
                       from public.messages where room_id = p_room and id > coalesce(p_after, 0) order by id limit 500) m)
  );
end $$;

create or replace function public.post_message(p_room text, p_token text, p_body text, p_image text default null) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text;
  v_body text := left(trim(replace(coalesce(p_body, ''), E'\r\n', E'\n')), 4000);
  v_img bytea;
  v_mime text;
  v_size integer;
  v_id bigint;
begin
  if not exists (select 1 from public.rooms where id = p_room and expires_at > now()) then
    raise exception 'This room is closed';
  end if;
  v_me := public.touch_participant(p_room, p_token);
  if v_me is null then raise exception 'Not a participant'; end if;

  if p_image is not null and p_image <> '' then
    begin
      v_img := decode(p_image, 'base64');
    exception when others then
      raise exception 'The image could not be read.';
    end;
    v_size := octet_length(v_img);
    if v_size > 2 * 1024 * 1024 then raise exception 'Images can be up to 2 MB.'; end if;
    -- The type comes from the file's first bytes, not from its name.
    if substring(v_img from 1 for 8) = '\x89504e470d0a1a0a'::bytea then v_mime := 'image/png';
    elsif substring(v_img from 1 for 3) = '\xffd8ff'::bytea then v_mime := 'image/jpeg';
    else raise exception 'Only PNG and JPEG images are allowed.';
    end if;
  end if;

  if v_body = '' and v_img is null then return null; end if;

  -- One writer at a time per room, so the checks below can't be raced.
  perform pg_advisory_xact_lock(hashtext('post_message:' || p_room));

  -- Ignore a double submit of the same message within 10 seconds.
  select id into v_id from public.messages
    where room_id = p_room and kind = 'message' and sender = v_me and body = v_body
      and image_size is not distinct from v_size
      and created_at > now() - interval '10 seconds'
    limit 1;
  if v_id is not null then return v_id; end if;

  if exists (select 1 from public.messages
             where room_id = p_room and kind = 'message' and sender = v_me and created_at > now() - interval '2 seconds') then
    raise exception 'Slow down: wait a couple of seconds before sending another message.';
  end if;
  if (select count(*) from public.messages where room_id = p_room and kind = 'message') >= 1000 then
    raise exception 'This room has reached its limit of 1000 messages.';
  end if;
  if v_img is not null then
    if (select count(*) from public.messages where room_id = p_room and image is not null) >= 20 then
      raise exception 'This room has reached its limit of 20 images.';
    end if;
    if (select coalesce(sum(image_size), 0) from public.messages where image is not null) + v_size > 300 * 1024 * 1024 then
      raise exception 'Image uploads are full right now. Try again later.';
    end if;
  end if;

  insert into public.messages (room_id, sender, body, image, image_mime, image_size)
    values (p_room, v_me, v_body, v_img, v_mime, v_size)
    returning id into v_id;
  -- Each message keeps the room open for another 24 hours.
  update public.rooms set expires_at = now() + interval '24 hours' where id = p_room;
  return v_id;
end $$;
