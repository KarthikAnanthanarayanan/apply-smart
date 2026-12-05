-- Scoring no longer works out which of the user's wanted roles a job matched (a card showed it only as its score ring's
-- tooltip), so job_matches.matched_title goes, and list_matches and match_cards no longer return it. Same arguments
-- and otherwise the same columns as before.
drop function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]);
drop function match_cards(uuid, uuid[]);
alter table job_matches drop column matched_title;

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
  more_places     smallint,
  apply_url       text,
  last_updated    timestamptz,
  match_score     smallint,
  scored_at       timestamptz,
  applied_at      timestamptz,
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
         m.match_score, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', l.path
  from job_matches m
  join jobs j on j.id = m.job_id
  left join logos l on l.company_id = j.company_id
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

create function match_cards(p_user_id uuid, p_job_ids uuid[])
returns table (
  job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
  last_updated timestamptz, match_score smallint, scored_at timestamptz, applied_at timestamptz,
  work_mode text, employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text
)
language sql stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', l.path
  from job_matches m
  join jobs j on j.id = m.job_id
  left join logos l on l.company_id = j.company_id
  where m.user_id = p_user_id and m.job_id = any (p_job_ids)
  order by m.match_score desc nulls last, m.job_id desc;
$$;
revoke execute on function match_cards(uuid, uuid[]) from public, anon, authenticated;
grant execute on function match_cards(uuid, uuid[]) to service_role;
