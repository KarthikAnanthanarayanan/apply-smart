-- Saving a profile no longer clears matches. profiles.profile_hash is the hash of the details a match is scored with
-- (level, education, experience, projects), and each match keeps the hash it was scored with: a match whose hash
-- differs from its user's is stale, stays listed, and is re-scored in place. Both are null for profiles and matches
-- from before this, which count as current until the user's details change.
--
-- profiles.last_scoring_ok: whether the user's last scoring run finished without errors (null before their first).
-- profiles.rescore_day and rescore_count: how many runs the user started re-scoring stale matches on that day.

alter table profiles
  add column profile_hash text,
  add column last_scoring_ok boolean,
  add column rescore_day date,
  add column rescore_count int not null default 0;

alter table job_matches add column profile_hash text;

-- The user's stale matches not applied to, highest previous score first, as candidates to score again.
create function stale_matches(
  p_user_id  uuid,
  p_limit    int
)
returns table (
  id             uuid,
  title          text,
  company_name   text,
  city           text,
  state          text,
  remote         boolean,
  raw_data       jsonb,
  best_rank      int,
  previous_score smallint
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, 0, m.match_score
  from job_matches m
  join profiles p on p.id = m.user_id
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id
    and m.applied_at is null
    and m.profile_hash is distinct from p.profile_hash
  order by m.match_score desc, j.id
  limit p_limit;
$$;
revoke execute on function stale_matches(uuid, int) from public, anon, authenticated;
grant execute on function stale_matches(uuid, int) to service_role;

-- Deletes the user's matches for jobs linked to removed roles (as match_candidates links them: the role's own title or
-- a synonym of one of its standard titles), keeping applied ones and those a remaining role still links. How many went.
create function remove_role_matches(
  p_user_id    uuid,
  p_removed    text[],
  p_remaining  text[]
)
returns int
language sql
set search_path = public
as $$
  with removed as (
    select unnest(p_removed) as title
    union
    select ts.title
    from title_synonyms ts
    where ts.standard_title_id in (select standard_title_id from title_synonyms where title = any (p_removed))
  ),
  remaining as (
    select unnest(p_remaining) as title
    union
    select ts.title
    from title_synonyms ts
    where ts.standard_title_id in (select standard_title_id from title_synonyms where title = any (p_remaining))
  ),
  deleted as (
    delete from job_matches m
    using jobs j
    where m.user_id = p_user_id
      and m.applied_at is null
      and j.id = m.job_id
      and j.normalised_title in (select title from removed)
      and j.normalised_title not in (select title from remaining where title is not null)
    returning 1
  )
  select count(*)::int from deleted;
$$;
revoke execute on function remove_role_matches(uuid, text[], text[]) from public, anon, authenticated;
grant execute on function remove_role_matches(uuid, text[], text[]) to service_role;

-- Counts a re-scoring run for the user on p_day, unless they've had p_max that day. Whether it was counted.
create function claim_rescore_run(
  p_user_id  uuid,
  p_day      date,
  p_max      int
)
returns boolean
language sql
set search_path = public
as $$
  with claimed as (
    update profiles
    set rescore_count = case when rescore_day = p_day then rescore_count + 1 else 1 end,
        rescore_day = p_day
    where id = p_user_id
      and (rescore_day is distinct from p_day or rescore_count < p_max)
    returning 1
  )
  select exists (select 1 from claimed);
$$;
revoke execute on function claim_rescore_run(uuid, date, int) from public, anon, authenticated;
grant execute on function claim_rescore_run(uuid, date, int) to service_role;
