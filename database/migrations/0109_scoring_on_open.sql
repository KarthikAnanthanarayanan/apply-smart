-- Users are scored when they open the app, not nightly: matches_stale says whether a confirmed user's matches are out
-- of date. They are when no full run has finished since their last full run started (a first run, or one that failed),
-- or a job changed or a newer match model was saved after their last run read the jobs (profiles.scored_state.at).
-- last_active_at only picked the users the nightly runs scored, so it goes, with touch_last_active.
create function matches_stale(p_user_id uuid)
returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select p.scored_state is null
        or exists (select 1 from jobs where changed_at > (p.scored_state->>'at')::timestamptz)
        or exists (select 1 from match_models where trained_at > (p.scored_state->>'at')::timestamptz)
    from profiles p
    where p.id = p_user_id and p.level is not null and p.wanted_roles <> '{}'
  ), false);
$$;

revoke execute on function matches_stale(uuid) from public, anon, authenticated;
grant execute on function matches_stale(uuid) to service_role;

drop function touch_last_active(uuid);
alter table profiles drop column last_active_at;
