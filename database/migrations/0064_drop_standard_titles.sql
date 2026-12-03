-- Matching compares title embeddings directly (0063), so the standard-title system goes: title_synonyms, standard_titles,
-- the titles cache, jobs.normalised_title, and the functions that only served them. Also gone: profiles.city and
-- profiles.state, which nothing used, and jobs.remote, which only repeated work_mode = 'remote'. Apply after 0063 and
-- npm run backfill:title-embeddings, which copy what matching still needs out of the titles cache.

-- A job a board marked remote with no work mode keeps it as its work mode before remote goes.
update jobs set work_mode = 'remote' where remote and work_mode is null;

-- The feeds no longer return remote: work_mode says it.
drop function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]);
create function list_matches(
  p_user_id           uuid,
  p_limit             int,
  p_view              text default 'open',
  p_after_score       smallint default null,
  p_after_scored_at   timestamptz default null,
  p_after_applied_at  timestamptz default null,
  p_after_job_id      uuid default null,
  p_words             text[] default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  apply_url       text,
  last_updated    timestamptz,
  match_score     smallint,
  reasons         text[],
  checks          text[],
  scored_at       timestamptz,
  applied_at      timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url, j.last_updated,
         m.match_score, m.gemini_reasons, m.gemini_checks, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null
          when 'yours' then m.applied_at is null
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
revoke execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
grant execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) to service_role;

drop function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid);
create function feed_jobs(
  p_limit          int,
  p_after_posted   timestamptz default null,
  p_after_updated  timestamptz default null,
  p_after_id       uuid default null,
  p_words          text[] default null,
  p_exclude_user   uuid default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  apply_url       text,
  last_updated    timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from jobs j
  join companies c on c.id = j.company_id
  where not c.intermediary
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;
revoke execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid) from public, anon, authenticated;
grant execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid) to service_role;

-- Functions only the standard-title system used.
drop function match_candidates(uuid, text[], int);
drop function related_candidates(uuid, text[], int);
drop function remove_role_matches(uuid, text[], text[]);
drop function untagged_titles(timestamptz);
drop function nearest_standard_titles(text[], int);

-- Its tables (title_synonyms first: it references standard_titles), with their indexes.
drop table title_synonyms;
drop table standard_titles;
drop table titles;

-- Columns, with their indexes and checks (jobs_normalised_title_idx, jobs_remote_matches_work_mode).
alter table jobs drop column normalised_title;
alter table jobs drop column remote;
alter table profiles drop column city;
alter table profiles drop column state;
