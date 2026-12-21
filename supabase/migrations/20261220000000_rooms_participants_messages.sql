create table public.rooms (
  id text primary key,
  topic text not null check (length(topic) between 1 and 300),
  created_at timestamptz not null default now()
);

create table public.participants (
  room_id text not null references public.rooms(id) on delete cascade,
  name text not null check (length(name) between 1 and 30),
  token text not null unique,
  last_seen timestamptz,
  primary key (room_id, name)
);

create table public.messages (
  id bigint generated always as identity primary key,
  room_id text not null references public.rooms(id) on delete cascade,
  sender text not null,
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index messages_room_id_idx on public.messages (room_id, id);

-- No policies: tables are closed to the API. Access only through the functions below.
alter table public.rooms enable row level security;
alter table public.participants enable row level security;
alter table public.messages enable row level security;

create function public.random_id() returns text
language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/', '-_');
$$;

create function public.create_room(p_topic text, p_names text[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_room text := public.random_id();
  v_name text;
  v_out jsonb := '[]'::jsonb;
  v_token text;
begin
  if p_names is null or cardinality(p_names) < 2 or cardinality(p_names) > 8 then
    raise exception 'A room needs 2 to 8 participants';
  end if;
  if (select count(distinct lower(trim(n))) from unnest(p_names) n) <> cardinality(p_names) then
    raise exception 'Participant names must be unique';
  end if;
  insert into public.rooms (id, topic) values (v_room, trim(p_topic));
  foreach v_name in array p_names loop
    v_token := public.random_id();
    insert into public.participants (room_id, name, token) values (v_room, trim(v_name), v_token);
    v_out := v_out || jsonb_build_object('name', trim(v_name), 'token', v_token);
  end loop;
  return jsonb_build_object('room_id', v_room, 'participants', v_out);
end $$;

-- Room state for the page and for polling. A valid token marks that participant as present.
create function public.room_state(p_room text, p_token text, p_after bigint default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_topic text;
  v_me text;
begin
  select topic into v_topic from public.rooms where id = p_room;
  if v_topic is null then return null; end if;
  if p_token is not null then
    update public.participants set last_seen = now()
      where room_id = p_room and token = p_token
      returning name into v_me;
  end if;
  return jsonb_build_object(
    'topic', v_topic,
    'me', v_me,
    'participants', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'last_seen', last_seen) order by name), '[]')
                     from public.participants where room_id = p_room),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'sender', sender, 'body', body, 'created_at', created_at) order by id), '[]')
                 from (select * from public.messages where room_id = p_room and id > coalesce(p_after, 0) order by id limit 500) m)
  );
end $$;

create function public.post_message(p_room text, p_token text, p_body text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text;
  v_body text := trim(replace(p_body, E'\r\n', E'\n'));
  v_id bigint;
begin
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
  return v_id;
end $$;

revoke execute on function public.random_id() from public, anon, authenticated;
grant execute on function public.create_room(text, text[]) to anon;
grant execute on function public.room_state(text, text, bigint) to anon;
grant execute on function public.post_message(text, text, text) to anon;
