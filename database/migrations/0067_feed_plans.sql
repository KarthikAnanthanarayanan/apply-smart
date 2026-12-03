-- feed_jobs, feed_count and match_view_counts took 3 to 9 seconds on live, and timed out under load: as SQL functions they
-- are planned without their arguments' values, and the planner then joined every job to every company (18 million
-- comparisons). Leaving out the jobs of the few intermediary companies with not exists keeps every plan cheap. Same
-- arguments, columns and rows.
create or replace function feed_jobs(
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
  where not exists (select 1 from companies c where c.id = j.company_id and c.intermediary)
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;

create or replace function feed_count(p_words text[] default null)
returns bigint
language sql
stable
set search_path = public
as $$
  select count(*) from jobs j
  where not exists (select 1 from companies c where c.id = j.company_id and c.intermediary)
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words));
$$;

create or replace function match_view_counts(p_user_id uuid)
returns table (yours bigint, more bigint, applied bigint)
language sql
stable
set search_path = public
as $$
  select (select count(*) from job_matches where user_id = p_user_id and applied_at is null),
         (select count(*)
          from jobs j
          where not exists (select 1 from companies c where c.id = j.company_id and c.intermediary)
            and not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)),
         (select count(*) from job_matches where user_id = p_user_id and applied_at is not null);
$$;
