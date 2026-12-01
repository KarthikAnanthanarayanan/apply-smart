create or replace function touch_last_active(p_user_id uuid)
returns void
language sql
as $$
  update profiles set last_active_at = now()
  where id = p_user_id
    and (last_active_at is null or last_active_at < now() - interval '20 hours');
$$;
