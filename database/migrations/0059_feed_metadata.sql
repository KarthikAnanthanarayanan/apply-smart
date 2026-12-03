-- The job lists carry each job's work mode, job type and posting date, and whether it's one of the freshest 20 open
-- jobs (by posted_at, across every open job, not per page). The visitor feed is newest first by posted_at, jobs without
-- one last. A user's matches split into Yours (score 60 or more), More roles (the rest) and Clicked (applied).

create function fresh_job_ids()
returns setof uuid
language sql
stable
set search_path = public
as $$
  select id from jobs where posted_at is not null order by posted_at desc nulls last, id desc limit 20;
$$;

drop function feed_jobs(int, smallint, timestamptz, uuid, text[]);

create function feed_jobs(
  p_limit          int,
  p_after_posted   timestamptz default null,
  p_after_updated  timestamptz default null,
  p_after_id       uuid default null,
  p_words          text[] default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  remote          boolean,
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
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from jobs j
  join companies c on c.id = j.company_id
  where not c.intermediary
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;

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
  remote          boolean,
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
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated,
         m.match_score, m.gemini_reasons, m.gemini_checks, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null
          when 'yours' then m.applied_at is null and m.match_score >= 60
          when 'more' then m.applied_at is null and m.match_score < 60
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

-- How many of the user's matches each view holds.
create function match_view_counts(p_user_id uuid)
returns table (yours bigint, more bigint, applied bigint)
language sql
stable
set search_path = public
as $$
  select count(*) filter (where applied_at is null and match_score >= 60),
         count(*) filter (where applied_at is null and match_score < 60),
         count(*) filter (where applied_at is not null)
  from job_matches
  where user_id = p_user_id;
$$;

revoke execute on function fresh_job_ids() from public, anon, authenticated;
revoke execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
revoke execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
revoke execute on function match_view_counts(uuid) from public, anon, authenticated;
grant execute on function fresh_job_ids() to service_role;
grant execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[]) to service_role;
grant execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) to service_role;
grant execute on function match_view_counts(uuid) to service_role;
