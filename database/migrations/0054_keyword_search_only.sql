-- Search is a keyword filter now: drop the role, company, type, remote and state filters and the phrase lookup behind AI search.

drop function feed_jobs(int, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]);
drop function feed_count(uuid[], boolean, text, text[], text, text[]);
drop function list_matches(uuid, int, smallint, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]);
drop function search_phrases(text[]);
drop function job_fits(text, text, text, boolean, boolean, text, text[], text, text[]);

create function feed_jobs(
  p_limit             int,
  p_after_updated     timestamptz default null,
  p_after_id          uuid default null,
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
  last_updated timestamptz
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated
  from jobs j
  where (p_after_id is null or (j.last_updated, j.id) < (p_after_updated, p_after_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by j.last_updated desc, j.id desc
  limit p_limit;
$$;

create function feed_count(p_words text[] default null)
returns bigint
language sql
stable
set search_path = public
as $$
  select count(*) from jobs j
  where p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words);
$$;

create function list_matches(
  p_user_id           uuid,
  p_limit             int,
  p_after_score       smallint default null,
  p_after_scored_at   timestamptz default null,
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
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by m.match_score desc, m.scored_at desc, m.job_id desc
  limit p_limit;
$$;

revoke execute on function feed_jobs(int, timestamptz, uuid, text[]) from public, anon, authenticated;
revoke execute on function feed_count(text[]) from public, anon, authenticated;
revoke execute on function list_matches(uuid, int, smallint, timestamptz, uuid, text[]) from public, anon, authenticated;
grant execute on function feed_jobs(int, timestamptz, uuid, text[]) to service_role;
grant execute on function feed_count(text[]) to service_role;
grant execute on function list_matches(uuid, int, smallint, timestamptz, uuid, text[]) to service_role;
