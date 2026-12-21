-- Rooms are opened only through open_room (server-only, rate limited).
-- create_room stays as an internal helper that open_room calls; it is no longer public.
revoke execute on function public.create_room(text, text[]) from public, anon, authenticated;
