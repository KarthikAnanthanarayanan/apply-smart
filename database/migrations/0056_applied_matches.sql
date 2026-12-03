-- A match the user has applied to keeps its score and notes and moves to their Applied list. list_matches lists one
-- view: open (not applied, best score first) or applied (most recently applied first).

alter table job_matches add column applied_at timestamptz;

drop function list_matches(uuid, int, smallint, timestamptz, uuid, text[]);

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
  job_id       uuid,
  title        text,
  company      text,
  city         text,
  state        text,
  remote       boolean,
  apply_url    text,
  last_updated timestamptz,
  match_score  smallint,
  reasons      text[],
  checks       text[],
  scored_at    timestamptz,
  applied_at   timestamptz
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated,
         m.match_score, m.gemini_reasons, m.gemini_checks, m.scored_at, m.applied_at
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and case p_view
          when 'open' then m.applied_at is null
            and (p_after_job_id is null
                 or (m.match_score, m.scored_at, m.job_id) < (p_after_score, p_after_scored_at, p_after_job_id))
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          else false
        end
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view = 'open' then m.match_score end desc,
           case when p_view = 'open' then m.scored_at end desc,
           m.job_id desc
  limit p_limit;
$$;

revoke execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
grant execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) to service_role;
