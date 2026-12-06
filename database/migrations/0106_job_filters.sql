-- Job filters: the lists and their counts take the states (full names), work modes and employment types the page has on.
-- Within a group any value passes; across groups all must. A remote job passes every state. Filters only hide jobs: no
-- score reads them.
create function job_passes(p_state text, p_work_mode text, p_employment_type text,
                           p_states text[], p_modes text[], p_types text[])
returns boolean
language sql immutable set search_path = public as $$
  select (p_states is null or p_work_mode = 'remote' or p_state = any (p_states))
     and (p_modes is null or p_work_mode = any (p_modes))
     and (p_types is null or p_employment_type = any (p_types));
$$;

drop function feed_jobs(integer, timestamptz, timestamptz, uuid, text[], uuid);
create function feed_jobs(p_limit integer, p_after_posted timestamptz default null, p_after_updated timestamptz default null,
                          p_after_id uuid default null, p_words text[] default null, p_exclude_user uuid default null,
                          p_states text[] default null, p_modes text[] default null, p_types text[] default null)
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
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id
                          and (m.match_score is not null or m.applied_at is not null)))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;

drop function feed_count(text[]);
create function feed_count(p_words text[] default null, p_states text[] default null, p_modes text[] default null,
                           p_types text[] default null)
returns bigint
language sql stable set search_path = public as $$
  select count(*) from jobs j
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types);
$$;

drop function list_matches(uuid, integer, text, smallint, timestamptz, timestamptz, uuid, text[]);
create function list_matches(p_user_id uuid, p_limit integer, p_view text default 'open', p_after_score smallint default null,
                             p_after_scored_at timestamptz default null, p_after_applied_at timestamptz default null,
                             p_after_job_id uuid default null, p_words text[] default null, p_states text[] default null,
                             p_modes text[] default null, p_types text[] default null)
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
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           case when p_view <> 'applied' then m.scored_at end desc,
           m.job_id desc
  limit p_limit;
$$;

-- With no filter on, More roles is counted without reading every job's row: the listed jobs less the user's matched ones.
drop function match_view_counts(uuid);
create function match_view_counts(p_user_id uuid, p_states text[] default null, p_modes text[] default null,
                                  p_types text[] default null)
returns table (yours bigint, more bigint, applied bigint)
language sql stable set search_path = public as $$
  with mine as (
    select m.match_score, m.applied_at
    from job_matches m
    join jobs j on j.id = m.job_id
    where m.user_id = p_user_id and (m.match_score is not null or m.applied_at is not null)
      and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
  )
  select (select count(*) from mine where applied_at is null),
         (select case when p_states is null and p_modes is null and p_types is null then (select count(*) from jobs)
                      else feed_count(null, p_states, p_modes, p_types) end)
           - (select count(*) from mine),
         (select count(*) from mine where applied_at is not null);
$$;

-- The work modes and employment types some job has: the filters offer only those.
create function job_kinds()
returns table (work_modes text[], employment_types text[])
language sql stable set search_path = public as $$
  select array(select distinct work_mode from jobs where work_mode is not null),
         array(select distinct employment_type from jobs where employment_type is not null);
$$;

revoke execute on function job_passes(text, text, text, text[], text[], text[]),
  feed_jobs(integer, timestamptz, timestamptz, uuid, text[], uuid, text[], text[], text[]),
  feed_count(text[], text[], text[], text[]),
  list_matches(uuid, integer, text, smallint, timestamptz, timestamptz, uuid, text[], text[], text[], text[]),
  match_view_counts(uuid, text[], text[], text[]),
  job_kinds() from public, anon, authenticated;
grant execute on function job_passes(text, text, text, text[], text[], text[]),
  feed_jobs(integer, timestamptz, timestamptz, uuid, text[], uuid, text[], text[], text[]),
  feed_count(text[], text[], text[], text[]),
  list_matches(uuid, integer, text, smallint, timestamptz, timestamptz, uuid, text[], text[], text[], text[]),
  match_view_counts(uuid, text[], text[], text[]),
  job_kinds() to service_role;
