-- Step 2 of the network rate limits: the web code now calls send_message and share_conversation
-- (service_role, with a network hash). Close the old entry points to the public key, so the limits
-- can't be skipped by calling them directly. They stay as internal helpers.

revoke execute on function public.post_message(text, text, text, text) from public, anon, authenticated;
revoke execute on function public.share_room(text, text) from public, anon, authenticated;
