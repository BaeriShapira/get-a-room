-- The secret between the database and /api/wake is made here and stays in Vault: nobody has to copy it.
-- The web server asks the database whether the value it was given is the right one.

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'wake_secret')
  where not exists (select 1 from vault.secrets where name = 'wake_secret');

create function public.check_wake_secret(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  -- Hashes are compared, so timing says nothing about the secret.
  select coalesce((select extensions.digest(decrypted_secret, 'sha256') = extensions.digest(p_secret, 'sha256')
                   from vault.decrypted_secrets where name = 'wake_secret'), false);
$$;
revoke execute on function public.check_wake_secret(text) from public, anon, authenticated;
grant execute on function public.check_wake_secret(text) to service_role;
