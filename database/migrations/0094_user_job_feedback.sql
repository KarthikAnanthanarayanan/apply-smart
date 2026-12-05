-- What each user did with each job they were shown, for retraining the match model on real behaviour
-- (npm run calibrate -- --with-feedback). One row per user and job, updated in place, never one per event:
--   best_pos    the job's best place in the user's Yours list when they saw or applied to it (1 is the top), null when
--               they only acted on it outside Yours (More roles)
--   seen_count  the sessions the job was seen in, in the top 20 of Yours (an outcome alone doesn't count it)
--   outcome     1 applied and kept, -1 applied and taken back (Undo or Move back), 0 seen only
--   updated_at  the last time any of these changed; the nightly cleanse deletes rows older than 90 days
-- Nothing about the user but their id: no resume text or personal details. Written only by the API, as the signed-in
-- user, through the two functions below, which work out each job's place themselves rather than trusting the browser.
create table user_job_feedback (
  user_id    uuid not null references profiles (id) on delete cascade,
  job_id     uuid not null references jobs (id) on delete cascade,
  best_pos   smallint check (best_pos >= 1),
  seen_count smallint not null default 1 check (seen_count >= 0),
  outcome    smallint not null default 0 check (outcome in (-1, 0, 1)),
  updated_at timestamptz not null default now(),
  primary key (user_id, job_id)
);
create index user_job_feedback_updated_at_idx on user_job_feedback (updated_at);
alter table user_job_feedback enable row level security; -- backend only: no browser access
revoke all on user_job_feedback from anon, authenticated;
grant select, insert, update, delete on user_job_feedback to service_role;

-- Each job's place in the user's Yours list, as list_matches orders it (score, then scored_at, then job id, all
-- descending), for the jobs of p_jobs in it; jobs not in Yours (applied, or not matched) aren't returned.
create function yours_positions(p_user_id uuid, p_jobs uuid[])
returns table (job_id uuid, pos int)
language sql
stable
set search_path = public
as $$
  select m.job_id,
         1 + (select count(*)::int
              from job_matches o
              where o.user_id = m.user_id
                and o.applied_at is null
                and (o.match_score, o.scored_at, o.job_id) > (m.match_score, m.scored_at, m.job_id))
  from job_matches m
  where m.user_id = p_user_id
    and m.applied_at is null
    and m.job_id = any (p_jobs);
$$;
revoke execute on function yours_positions(uuid, uuid[]) from public, anon, authenticated;
grant execute on function yours_positions(uuid, uuid[]) to service_role;

-- The user saw these jobs in a session (the browser sends each at most once a session): each one in the top 20 of
-- their Yours list counts one more sighting at its place now. Jobs elsewhere are ignored. The number recorded.
create function record_jobs_seen(p_user_id uuid, p_jobs uuid[])
returns int
language sql
set search_path = public
as $$
  with seen as (
    insert into user_job_feedback as f (user_id, job_id, best_pos)
    select p_user_id, y.job_id, y.pos::smallint
    from yours_positions(p_user_id, p_jobs[1:50]) y
    where y.pos <= 20
    on conflict (user_id, job_id) do update
      set seen_count = least(f.seen_count + 1, 32767),
          best_pos = least(f.best_pos, excluded.best_pos),
          updated_at = now()
    returning 1
  )
  select count(*)::int from seen;
$$;
revoke execute on function record_jobs_seen(uuid, uuid[]) from public, anon, authenticated;
grant execute on function record_jobs_seen(uuid, uuid[]) to service_role;

-- The user applied to a job (1) or took it back (-1), once the match is updated (so the job exists). Applying records
-- the job's place among the user's open matches, as one it was seen at, when it has a score (a More roles job has
-- none); least() ignores a null place.
create function record_job_outcome(p_user_id uuid, p_job_id uuid, p_outcome smallint)
returns void
language sql
set search_path = public
as $$
  insert into user_job_feedback as f (user_id, job_id, best_pos, seen_count, outcome)
  select p_user_id, p_job_id,
         case when p_outcome = 1 then
           (select (1 + (select count(*)
                         from job_matches o
                         where o.user_id = m.user_id
                           and o.applied_at is null
                           and o.job_id <> m.job_id
                           and (o.match_score, o.scored_at, o.job_id) > (m.match_score, m.scored_at, m.job_id)))::smallint
            from job_matches m
            where m.user_id = p_user_id and m.job_id = p_job_id and m.match_score is not null)
         end,
         0, p_outcome
  where exists (select 1 from profiles where id = p_user_id)
    and exists (select 1 from jobs where id = p_job_id)
  on conflict (user_id, job_id) do update
    set outcome = excluded.outcome,
        best_pos = least(f.best_pos, excluded.best_pos),
        updated_at = now();
$$;
revoke execute on function record_job_outcome(uuid, uuid, smallint) from public, anon, authenticated;
grant execute on function record_job_outcome(uuid, uuid, smallint) to service_role;
