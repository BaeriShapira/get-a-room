-- Rate limits per network on sending messages, images and shares.
-- The publishable key is public, so limits must live in the database and the functions must not be
-- callable with that key. New entry points take a keyed hash of the network (from the server, which
-- holds the secret key) and are for service_role only; they wrap the existing functions.
-- Step 2 (20261221090000) closes the old entry points to anon, after the web code uses the new ones.

create table public.rate_events (
  net text not null,
  action text not null,
  created_at timestamptz not null default now()
);
create index rate_events_lookup_idx on public.rate_events (net, action, created_at);
alter table public.rate_events enable row level security;

-- Records one action for a network, or raises if the network is over its limit for the last hour.
create function public.take_rate(p_net text, p_action text, p_limit integer, p_message text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_net is null or p_net = '' then raise exception 'Missing network.'; end if;
  perform pg_advisory_xact_lock(hashtext('rate:' || p_net || ':' || p_action));
  if (select count(*) from public.rate_events
      where net = p_net and action = p_action and created_at > now() - interval '1 hour') >= p_limit then
    raise exception '%', p_message;
  end if;
  insert into public.rate_events (net, action) values (p_net, p_action);
end $$;

-- Sending: 600 messages and 30 images per hour per network, on top of the per-participant and per-room limits.
-- If the message is refused later (too fast, room full), the whole call rolls back and nothing is counted.
create function public.send_message(p_room text, p_token text, p_body text, p_image text, p_net text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.take_rate(p_net, 'message', 600, 'Too many messages from your network. Try again later.');
  if p_image is not null then
    perform public.take_rate(p_net, 'image', 30, 'Too many images from your network. Try again later.');
  end if;
  return public.post_message(p_room, p_token, p_body, p_image);
end $$;

-- Sharing: 20 shared copies per hour per network.
create function public.share_conversation(p_room text, p_token text, p_net text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.take_rate(p_net, 'share', 20, 'Too many shares from your network. Try again later.');
  return public.share_room(p_room, p_token);
end $$;

revoke execute on function public.take_rate(text, text, integer, text) from public, anon, authenticated;
revoke execute on function public.send_message(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.share_conversation(text, text, text) from public, anon, authenticated;
grant execute on function public.send_message(text, text, text, text, text) to service_role;
grant execute on function public.share_conversation(text, text, text) to service_role;

-- Events only matter for an hour.
select cron.schedule('delete-old-rate-events', '*/10 * * * *', $$delete from public.rate_events where created_at < now() - interval '1 hour'$$);
