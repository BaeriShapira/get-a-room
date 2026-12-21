-- Link preview image for a shared conversation (1200x630 PNG, drawn in the sharer's browser).
-- Set once, right after the share is made, by whoever holds its delete key; deleted with the share.

alter table public.shares add column og_image bytea;
alter table public.shares add constraint shares_og_image_size check (og_image is null or octet_length(og_image) <= 400 * 1024);

create function public.set_share_image(p_share text, p_key text, p_image text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_png bytea;
begin
  begin
    v_png := decode(p_image, 'base64');
  exception when others then
    return false;
  end;
  if v_png is null or octet_length(v_png) > 400 * 1024 or substring(v_png from 1 for 8) <> '\x89504e470d0a1a0a'::bytea then
    return false;
  end if;
  update public.shares set og_image = v_png
    where id = p_share and delete_key = p_key and og_image is null and expires_at > now();
  return found;
end $$;

-- Public, like the conversation itself: anyone with the link (and link-preview crawlers) can read it.
create function public.shared_og(p_share text) returns text
language sql stable security definer set search_path = '' as $$
  select encode(og_image, 'base64') from public.shares where id = p_share and expires_at > now() and og_image is not null;
$$;

revoke execute on function public.set_share_image(text, text, text) from public, anon, authenticated;
grant execute on function public.set_share_image(text, text, text) to service_role;
revoke execute on function public.shared_og(text) from public;
grant execute on function public.shared_og(text) to anon;
