-- Shared conversations: a read-only copy of a room, kept for 30 days at its own address (/s/<id>).
-- The room itself is still deleted 24 hours after its last message; only what someone chose to
-- share is kept, and whoever shared it can delete it with its delete key.

create table public.shares (
  id text primary key,
  room_id text, -- no foreign key: the copy outlives the room
  topic text not null,
  participants jsonb not null,
  messages jsonb not null,
  delete_key text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days'
);
create index shares_room_id_idx on public.shares (room_id);
create index shares_expires_at_idx on public.shares (expires_at);

create table public.share_images (
  share_id text not null references public.shares(id) on delete cascade,
  message_id bigint not null,
  mime text not null,
  data bytea not null,
  size integer not null,
  primary key (share_id, message_id)
);

alter table public.shares enable row level security;
alter table public.share_images enable row level security;

-- Creates a share of a room. Only a participant (with their token) can share. At most 10 per room.
create function public.share_room(p_room text, p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_topic text;
  v_me text;
  v_id text := public.random_id();
  v_key text := public.random_id();
  v_expires timestamptz;
begin
  select topic into v_topic from public.rooms where id = p_room and expires_at > now();
  if v_topic is null then raise exception 'This room is closed'; end if;
  select name into v_me from public.participants where room_id = p_room and token = p_token;
  if v_me is null then raise exception 'Not a participant'; end if;

  perform pg_advisory_xact_lock(hashtext('share_room:' || p_room));
  if (select count(*) from public.shares where room_id = p_room) >= 10 then
    raise exception 'This room has been shared 10 times already.';
  end if;
  if not exists (select 1 from public.messages where room_id = p_room and kind = 'message') then
    raise exception 'Nothing to share yet.';
  end if;
  if (select coalesce(sum(size), 0) from public.share_images)
     + (select coalesce(sum(image_size), 0) from public.messages where room_id = p_room and image is not null)
     > 300 * 1024 * 1024 then
    raise exception 'Sharing is full right now. Try again later.';
  end if;

  insert into public.shares (id, room_id, topic, participants, messages, delete_key)
  values (
    v_id, p_room, v_topic,
    (select coalesce(jsonb_agg(jsonb_build_object('name', name) order by name), '[]') from public.participants where room_id = p_room),
    (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at, 'image', image is not null, 'kind', kind) order by id), '[]')
       from public.messages where room_id = p_room),
    v_key
  )
  returning expires_at into v_expires;

  insert into public.share_images (share_id, message_id, mime, data, size)
    select v_id, id, image_mime, image, image_size from public.messages where room_id = p_room and image is not null;

  return jsonb_build_object('id', v_id, 'delete_key', v_key, 'expires_at', v_expires);
end $$;

create function public.shared_conversation(p_share text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('topic', topic, 'participants', participants, 'messages', messages, 'created_at', created_at, 'expires_at', expires_at)
  from public.shares where id = p_share and expires_at > now();
$$;

create function public.shared_image(p_share text, p_message bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('mime', i.mime, 'data', encode(i.data, 'base64'))
  from public.share_images i
  join public.shares s on s.id = i.share_id and s.expires_at > now()
  where i.share_id = p_share and i.message_id = p_message;
$$;

create function public.delete_share(p_share text, p_key text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.shares where id = p_share and delete_key = p_key;
  return found;
end $$;

revoke execute on function public.share_room(text, text) from public;
revoke execute on function public.shared_conversation(text) from public;
revoke execute on function public.shared_image(text, bigint) from public;
revoke execute on function public.delete_share(text, text) from public;
grant execute on function public.share_room(text, text) to anon;
grant execute on function public.shared_conversation(text) to anon;
grant execute on function public.shared_image(text, bigint) to anon;
grant execute on function public.delete_share(text, text) to anon;

-- Expired shares are deleted every hour (their images go with them).
select cron.schedule('delete-expired-shares', '17 * * * *', $$delete from public.shares where expires_at <= now()$$);
