-- job_matches loses scored_at and taken_back. Yours is ordered by score, then job id. Taking an apply back clears
-- applied_at and nothing else: for retraining, the row is then one the user only saw (userFeedback.ts).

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
                and (o.match_score, o.job_id) > (m.match_score, m.job_id))
  from job_matches m
  where m.user_id = p_user_id
    and m.applied_at is null
    and m.match_score is not null
    and m.job_id = any (p_jobs);
$$;

-- The user applied to the job, as the API has already marked applied_at: records the best place it reached in Yours.
drop function record_job_outcome(uuid, uuid, smallint);
create function record_apply(p_user_id uuid, p_job_id uuid)
returns void
language sql set search_path = public as $$
  insert into job_matches as m (user_id, job_id, best_pos, feedback_at)
  select p_user_id, p_job_id,
         (select (1 + (select count(*)
                       from job_matches o
                       where o.user_id = s.user_id
                         and o.applied_at is null
                         and o.match_score is not null
                         and o.job_id <> s.job_id
                         and (o.match_score, o.job_id) > (s.match_score, s.job_id)))::smallint
          from job_matches s
          where s.user_id = p_user_id and s.job_id = p_job_id and s.match_score is not null),
         now()
  where exists (select 1 from profiles where id = p_user_id)
    and exists (select 1 from jobs where id = p_job_id)
  on conflict (user_id, job_id) do update
    set best_pos = least(m.best_pos, excluded.best_pos),
        feedback_at = now();
$$;

drop function match_cards(uuid, uuid[]);
create function match_cards(p_user_id uuid, p_job_ids uuid[])
returns table (job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
               last_updated timestamptz, match_score smallint, applied_at timestamptz, work_mode text,
               employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text)
language sql stable set search_path = public as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from job_matches m
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id and m.job_id = any (p_job_ids)
    and (m.match_score is not null or m.applied_at is not null)
  order by m.match_score desc nulls last, m.job_id desc;
$$;

drop function list_matches(uuid, integer, text, smallint, timestamptz, timestamptz, uuid, text[], text[], text[], text[]);
create function list_matches(p_user_id uuid, p_limit integer, p_view text default 'open', p_after_score smallint default null,
                             p_after_applied_at timestamptz default null, p_after_job_id uuid default null,
                             p_words text[] default null, p_states text[] default null, p_modes text[] default null,
                             p_types text[] default null)
returns table (job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
               last_updated timestamptz, match_score smallint, applied_at timestamptz, work_mode text,
               employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text)
language sql stable set search_path = public as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.applied_at,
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
    and (p_view = 'applied' or p_after_job_id is null or (m.match_score, m.job_id) < (p_after_score, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           m.job_id desc
  limit p_limit;
$$;

revoke execute on function record_apply(uuid, uuid), match_cards(uuid, uuid[]),
  list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]) from public, anon, authenticated;
grant execute on function record_apply(uuid, uuid), match_cards(uuid, uuid[]),
  list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]) to service_role;

alter table job_matches drop column scored_at, drop column taken_back;
create index job_matches_user_score_idx on job_matches (user_id, match_score desc, job_id desc);
