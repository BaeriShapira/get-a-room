-- Message limits: one message every 2 seconds per participant, 1000 messages per room.
-- Protects rooms from flooding, including an agent stuck in a loop.

create or replace function public.post_message(p_room text, p_token text, p_body text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me text;
  v_body text := left(trim(replace(p_body, E'\r\n', E'\n')), 4000);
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

  -- One writer at a time per room, so the checks below can't be raced.
  perform pg_advisory_xact_lock(hashtext('post_message:' || p_room));

  -- Ignore a double submit of the same text within 10 seconds.
  select id into v_id from public.messages
    where room_id = p_room and sender = v_me and body = v_body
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

  insert into public.messages (room_id, sender, body) values (p_room, v_me, v_body)
    returning id into v_id;
  -- Each message keeps the room open for another 24 hours.
  update public.rooms set expires_at = now() + interval '24 hours' where id = p_room;
  return v_id;
end $$;
