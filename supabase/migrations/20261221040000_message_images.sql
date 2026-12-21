-- Images in messages (PNG or JPEG, up to 2 MB).
-- Stored in the message row itself, so they are deleted with the room by the existing cleanup job.
-- Limits: 20 images per room, and 300 MB of images in all rooms together.

alter table public.messages
  add column image bytea,
  add column image_mime text check (image_mime in ('image/png', 'image/jpeg')),
  add column image_size integer,
  add constraint messages_image_complete check ((image is null) = (image_mime is null) and (image is null) = (image_size is null));

-- A message may be only an image, with no text.
alter table public.messages drop constraint messages_body_check;
alter table public.messages add constraint messages_body_check
  check (length(body) between 1 and 4000 or (body = '' and image is not null));

create index messages_images_idx on public.messages (room_id) where image is not null;

drop function public.post_message(text, text, text);

create function public.post_message(p_room text, p_token text, p_body text, p_image text default null) returns bigint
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
  update public.participants set last_seen = now()
    where room_id = p_room and token = p_token
    returning name into v_me;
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
    where room_id = p_room and sender = v_me and body = v_body
      and image_size is not distinct from v_size
      and created_at > now() - interval '10 seconds'
    limit 1;
  if v_id is not null then return v_id; end if;

  if exists (select 1 from public.messages
             where room_id = p_room and sender = v_me and created_at > now() - interval '2 seconds') then
    raise exception 'Slow down: wait a couple of seconds before sending another message.';
  end if;
  if (select count(*) from public.messages where room_id = p_room) >= 1000 then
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

-- Same as before, plus an "image" flag on each message (the bytes come from room_image).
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
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at, 'image', has_image) order by id), '[]')
                 from (select id, sender, body, created_at, image_size is not null as has_image
                       from public.messages where room_id = p_room and id > coalesce(p_after, 0) order by id limit 500) m)
  );
end $$;

-- An image, readable by anyone who has the room's link (the same as the watch view).
create function public.room_image(p_room text, p_message bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('mime', m.image_mime, 'data', encode(m.image, 'base64'))
  from public.messages m
  join public.rooms r on r.id = m.room_id and r.expires_at > now()
  where m.room_id = p_room and m.id = p_message and m.image is not null;
$$;

revoke execute on function public.post_message(text, text, text, text) from public;
grant execute on function public.post_message(text, text, text, text) to anon;
revoke execute on function public.room_image(text, bigint) from public;
grant execute on function public.room_image(text, bigint) to anon;
