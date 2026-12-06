-- Three tables fold into the rows they belong to, and the browser reads no table (nothing used Realtime).
--   user_job_feedback -> job_matches: one row per user and job holds its score, whether they applied, and what they did
--     with it for retraining (userFeedback.ts). Applying is applied_at alone: outcome 1 was applied_at, -1 is taken_back,
--     0 neither. A row is Yours while it has a score and isn't applied to; a row kept only for its feedback has neither.
--   logos -> companies.logo_path: one logo a company.
--   user_role_summaries -> profiles.wanted_roles and role_summaries: the user's roles in their order, each with its
--     summary (null while it isn't worked out).

-- ---- job_matches takes user_job_feedback
alter table job_matches
  add column best_pos smallint check (best_pos >= 1),
  add column seen_count smallint not null default 0 check (seen_count >= 0),
  add column taken_back boolean not null default false,
  add column feedback_at timestamptz,
  alter column scored_at drop not null,
  alter column scored_at drop default,
  drop constraint job_matches_scored_or_applied;

insert into job_matches as m (user_id, job_id, scored_at, best_pos, seen_count, taken_back, feedback_at)
select f.user_id, f.job_id, null, f.best_pos, f.seen_count, f.outcome = -1, f.updated_at from user_job_feedback f
on conflict (user_id, job_id) do update
  set best_pos = excluded.best_pos, seen_count = excluded.seen_count, taken_back = excluded.taken_back,
      feedback_at = excluded.feedback_at;

alter table job_matches add constraint job_matches_kept_for_something
  check (match_score is not null or applied_at is not null or feedback_at is not null);
drop function record_job_outcome(uuid, uuid, smallint);
drop function record_jobs_seen(uuid, uuid[]);
drop table user_job_feedback;

-- Yours: a score, not applied to.
create or replace function yours_positions(p_user_id uuid, p_jobs uuid[])
returns table (job_id uuid, pos integer)
language sql stable set search_path = public as $$
  select m.job_id,
         1 + (select count(*)::int
              from job_matches o
              where o.user_id = m.user_id
                and o.applied_at is null
                and o.match_score is not null
                and (o.match_score, o.scored_at, o.job_id) > (m.match_score, m.scored_at, m.job_id))
  from job_matches m
  where m.user_id = p_user_id
    and m.applied_at is null
    and m.match_score is not null
    and m.job_id = any (p_jobs);
$$;

-- The user applied to the job (1) or took it back (-1), as the API has already marked applied_at: an apply records the
-- best place the job reached in Yours.
create function record_job_outcome(p_user_id uuid, p_job_id uuid, p_outcome smallint)
returns void
language sql set search_path = public as $$
  insert into job_matches as m (user_id, job_id, best_pos, taken_back, feedback_at)
  select p_user_id, p_job_id,
         case when p_outcome = 1 then
           (select (1 + (select count(*)
                         from job_matches o
                         where o.user_id = s.user_id
                           and o.applied_at is null
                           and o.match_score is not null
                           and o.job_id <> s.job_id
                           and (o.match_score, o.scored_at, o.job_id) > (s.match_score, s.scored_at, s.job_id)))::smallint
            from job_matches s
            where s.user_id = p_user_id and s.job_id = p_job_id and s.match_score is not null)
         end,
         p_outcome = -1, now()
  where exists (select 1 from profiles where id = p_user_id)
    and exists (select 1 from jobs where id = p_job_id)
  on conflict (user_id, job_id) do update
    set taken_back = excluded.taken_back,
        best_pos = least(m.best_pos, excluded.best_pos),
        feedback_at = now();
$$;

-- The jobs of Yours the user saw in a session: each in its top 20 counts one more sighting at its place. How many.
create function record_jobs_seen(p_user_id uuid, p_jobs uuid[])
returns integer
language sql set search_path = public as $$
  with seen as (
    update job_matches m
    set seen_count = least(m.seen_count + 1, 32767),
        best_pos = least(m.best_pos, y.pos::smallint),
        feedback_at = now()
    from yours_positions(p_user_id, p_jobs[1:50]) y
    where m.user_id = p_user_id and m.job_id = y.job_id and y.pos <= 20
    returning 1
  )
  select count(*)::int from seen;
$$;

revoke execute on function record_job_outcome(uuid, uuid, smallint) from public, anon, authenticated;
revoke execute on function record_jobs_seen(uuid, uuid[]) from public, anon, authenticated;
grant execute on function record_job_outcome(uuid, uuid, smallint) to service_role;
grant execute on function record_jobs_seen(uuid, uuid[]) to service_role;

create or replace function match_view_counts(p_user_id uuid)
returns table (yours bigint, more bigint, applied bigint)
language sql stable set search_path = public as $$
  select (select count(*) from job_matches where user_id = p_user_id and applied_at is null and match_score is not null),
         (select count(*) from jobs)
           - (select count(*) from job_matches where user_id = p_user_id and (match_score is not null or applied_at is not null)),
         (select count(*) from job_matches where user_id = p_user_id and applied_at is not null);
$$;

-- Nothing subscribes to job_matches' changes (the page hears of a run's matches from the API), so the browser, which
-- read its own rows only for Realtime, reads none: the API reads everything.
alter publication supabase_realtime drop table job_matches;
drop policy "own matches: read" on job_matches;
revoke select on job_matches from authenticated;

-- ---- companies take logos
alter table companies add column logo_path text check (length(logo_path) <= 200);
update companies c set logo_path = l.path from logos l where l.company_id = c.id;
drop table logos;

create or replace function feed_jobs(p_limit integer, p_after_posted timestamptz default null, p_after_updated timestamptz default null,
                                     p_after_id uuid default null, p_words text[] default null, p_exclude_user uuid default null)
returns table (job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
               last_updated timestamptz, work_mode text, employment_type text, posted_at timestamptz, is_fresh boolean,
               pay jsonb, logo text)
language sql stable set search_path = public as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from jobs j
  join companies c on c.id = j.company_id
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id
                          and (m.match_score is not null or m.applied_at is not null)))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;

create or replace function list_matches(p_user_id uuid, p_limit integer, p_view text default 'open', p_after_score smallint default null,
                                        p_after_scored_at timestamptz default null, p_after_applied_at timestamptz default null,
                                        p_after_job_id uuid default null, p_words text[] default null)
returns table (job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
               last_updated timestamptz, match_score smallint, scored_at timestamptz, applied_at timestamptz, work_mode text,
               employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text)
language sql stable set search_path = public as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from job_matches m
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null and m.match_score is not null
          when 'yours' then m.applied_at is null and m.match_score is not null
          else false
        end
    and (p_view = 'applied' or p_after_job_id is null
         or (m.match_score, m.scored_at, m.job_id) < (p_after_score, p_after_scored_at, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           case when p_view <> 'applied' then m.scored_at end desc,
           m.job_id desc
  limit p_limit;
$$;

create or replace function match_cards(p_user_id uuid, p_job_ids uuid[])
returns table (job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
               last_updated timestamptz, match_score smallint, scored_at timestamptz, applied_at timestamptz, work_mode text,
               employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text)
language sql stable set search_path = public as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from job_matches m
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id and m.job_id = any (p_job_ids)
    and (m.match_score is not null or m.applied_at is not null)
  order by m.match_score desc nulls last, m.job_id desc;
$$;

-- ---- profiles take user_role_summaries
alter table profiles
  add column wanted_roles text[] not null default '{}' check (cardinality(wanted_roles) <= 10),
  add column role_summaries text[] not null default '{}';
alter table profiles add constraint profiles_role_summaries_match check (cardinality(role_summaries) = cardinality(wanted_roles));
update profiles p
set wanted_roles = r.titles, role_summaries = r.summaries
from (select user_id, array_agg(role_title order by position) as titles, array_agg(summary order by position) as summaries
      from user_role_summaries group by user_id) r
where r.user_id = p.id;
drop table user_role_summaries;
