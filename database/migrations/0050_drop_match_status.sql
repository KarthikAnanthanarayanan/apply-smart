-- job_matches.status goes: nothing sets it. list_matches loses its status filter and column, and signed-in users lose
-- the update policy that only let them set it.
drop policy "own matches: update" on job_matches;
drop function list_matches(uuid, text, int, smallint, timestamptz, uuid);
alter table job_matches drop column status;

-- list_matches: one page of a user's matches with their jobs, best score first, then most recently scored. The page
-- after a row starts from that row's (match_score, scored_at, job_id), so rows scored meanwhile never shift the pages.
create function list_matches(
  p_user_id         uuid,
  p_limit           int,
  p_after_score     smallint default null,
  p_after_scored_at timestamptz default null,
  p_after_job_id    uuid default null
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
  scored_at    timestamptz
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated,
         m.match_score, m.gemini_reasons, m.gemini_checks, m.scored_at
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and (p_after_job_id is null
         or (m.match_score, m.scored_at, m.job_id) < (p_after_score, p_after_scored_at, p_after_job_id))
  order by m.match_score desc, m.scored_at desc, m.job_id desc
  limit p_limit;
$$;

-- Backend only: it takes any user's id.
revoke execute on function list_matches(uuid, int, smallint, timestamptz, uuid) from public, anon, authenticated;
grant execute on function list_matches(uuid, int, smallint, timestamptz, uuid) to service_role;
