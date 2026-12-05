-- The cards of some of the user's matches, as list_matches gives each: what the live scoring stream sends as a run
-- saves them (server/src/api/routes/matches.ts, GET /matches/stream), best first.
create function match_cards(p_user_id uuid, p_job_ids uuid[])
returns table (
  job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text,
  last_updated timestamptz, match_score smallint, matched_title text, scored_at timestamptz, applied_at timestamptz,
  work_mode text, employment_type text, posted_at timestamptz, is_fresh boolean, pay jsonb, logo text
)
language sql stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.matched_title, m.scored_at, m.applied_at,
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
