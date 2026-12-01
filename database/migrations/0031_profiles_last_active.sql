-- When the user last used the API. Nightly scoring runs only for users active within ACTIVE_USER_DAYS, so the free
-- tier's daily generation requests go to people still using the app.
alter table profiles add column last_active_at timestamptz;

-- Existing users count as active from now, so nobody's nightly scoring stops the night this is applied.
update profiles set last_active_at = now();

-- The API's auth middleware calls this on a user's requests. It writes at most once a day per user, however many
-- requests or API processes there are, and does nothing for a user with no profile yet (uploading creates it).
create function touch_last_active(p_user_id uuid)
returns void
language sql
as $$
  update profiles set last_active_at = now()
  where id = p_user_id
    and (last_active_at is null or last_active_at < now() - interval '1 day');
$$;

revoke execute on function touch_last_active(uuid) from public, anon, authenticated;
grant execute on function touch_last_active(uuid) to service_role;
