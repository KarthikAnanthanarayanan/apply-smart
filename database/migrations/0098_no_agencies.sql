-- Recruitment agencies and job aggregators are treated like every other company: their jobs are in the visitor feed and
-- its counts, their logos are fetched, and the nightly cleanse no longer flags them, so companies.intermediary goes. A
-- job shows the employer it's attributed to: jobs.company_name, the employer a Prosple role names, otherwise its
-- company's name. Same arguments and columns as before.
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
  more_places     smallint,
  apply_url       text,
  last_updated    timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean,
  pay             jsonb,
  logo            text
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', l.path
  from jobs j
  left join logos l on l.company_id = j.company_id
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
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
  where p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words);
$$;

-- More roles' count, without reading every job's row: the listed jobs less the user's matched ones.
create or replace function match_view_counts(p_user_id uuid)
returns table (yours bigint, more bigint, applied bigint)
language sql
stable
set search_path = public
as $$
  select (select count(*) from job_matches where user_id = p_user_id and applied_at is null),
         (select count(*) from jobs) - (select count(*) from job_matches where user_id = p_user_id),
         (select count(*) from job_matches where user_id = p_user_id and applied_at is not null);
$$;

create or replace function logo_companies()
returns table (
  company_id       uuid,
  name             text,
  company_board_id text,
  hosts            text[],
  logo_path        text
)
language sql
stable
set search_path = public
as $$
  select c.id, c.name, c.company_board_id,
         coalesce((
           select array_agg(distinct lower(m[1]))
           from (select j.raw_data, j.apply_url from jobs j
                 where j.company_id = c.id order by j.last_updated desc limit 20) j
           cross join lateral regexp_matches(j.raw_data::text || ' ' || coalesce(j.apply_url, ''),
                                             '(?:https?://|www\.)([a-z0-9.-]+\.[a-z]{2,})', 'gi') m
         ), '{}'),
         l.path
  from companies c
  left join logos l on l.company_id = c.id
  where exists (select 1 from jobs j where j.company_id = c.id)
  order by c.id;
$$;

alter table companies drop column intermediary;
