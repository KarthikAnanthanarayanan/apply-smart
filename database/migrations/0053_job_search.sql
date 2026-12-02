create function job_fits(
  p_title             text,
  p_company_name      text,
  p_job_state         text,
  p_job_remote        boolean,
  p_remote            boolean,
  p_state             text,
  p_title_patterns    text[],
  p_company           text,
  p_words             text[]
)
returns boolean
language sql
immutable
as $$
  select (p_remote is null or p_job_remote = p_remote)
     and (p_state is null or p_job_state = p_state)
     and (p_title_patterns is null or p_title ~* all (p_title_patterns))
     and (p_company is null or lower(p_company_name) = lower(p_company))
     and (p_words is null or (p_title || ' ' || coalesce(p_company_name, '')) ilike all (p_words));
$$;

create function feed_jobs(
  p_limit             int,
  p_after_updated     timestamptz default null,
  p_after_id          uuid default null,
  p_standard_titles   uuid[] default null,
  p_remote            boolean default null,
  p_state             text default null,
  p_title_patterns    text[] default null,
  p_company           text default null,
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
    and job_fits(j.title, j.company_name, j.state, j.remote, p_remote, p_state, p_title_patterns, p_company, p_words)
    and (p_standard_titles is null
         or j.normalised_title in (select s.title from title_synonyms s
                                   where s.standard_title_id = any (p_standard_titles) and s.rank <= 2))
  order by j.last_updated desc, j.id desc
  limit p_limit;
$$;

create function feed_count(
  p_standard_titles   uuid[] default null,
  p_remote            boolean default null,
  p_state             text default null,
  p_title_patterns    text[] default null,
  p_company           text default null,
  p_words             text[] default null
)
returns bigint
language sql
stable
set search_path = public
as $$
  select count(*) from jobs j
  where job_fits(j.title, j.company_name, j.state, j.remote, p_remote, p_state, p_title_patterns, p_company, p_words)
    and (p_standard_titles is null
         or j.normalised_title in (select s.title from title_synonyms s
                                   where s.standard_title_id = any (p_standard_titles) and s.rank <= 2));
$$;

drop function list_matches(uuid, int, smallint, timestamptz, uuid);

create function list_matches(
  p_user_id           uuid,
  p_limit             int,
  p_after_score       smallint default null,
  p_after_scored_at   timestamptz default null,
  p_after_job_id      uuid default null,
  p_standard_titles   uuid[] default null,
  p_remote            boolean default null,
  p_state             text default null,
  p_title_patterns    text[] default null,
  p_company           text default null,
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
    and job_fits(j.title, j.company_name, j.state, j.remote, p_remote, p_state, p_title_patterns, p_company, p_words)
    and (p_standard_titles is null
         or j.normalised_title in (select s.title from title_synonyms s
                                   where s.standard_title_id = any (p_standard_titles) and s.rank <= 2))
  order by m.match_score desc, m.scored_at desc, m.job_id desc
  limit p_limit;
$$;

create function search_phrases(p_phrases text[])
returns table (
  phrase  text,
  kind    text,
  id      uuid,
  label   text
)
language sql
stable
set search_path = public, extensions
as $$
  select s.title, 'role', t.id, t.name
  from title_synonyms s
  join standard_titles t on t.id = s.standard_title_id
  left join titles w on w.title = s.title
  where s.title = any (p_phrases) and s.rank = 1
    and (w.embedding is null or t.embedding is null or 1 - (w.embedding <=> t.embedding) >= 0.65)
  union all
  select distinct on (lower(trim(c.name))) lower(trim(c.name)), 'company', c.id, c.name
  from companies c
  where lower(trim(c.name)) = any (p_phrases);
$$;

revoke execute on function job_fits(text, text, text, boolean, boolean, text, text[], text, text[]) from public, anon, authenticated;
revoke execute on function feed_jobs(int, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]) from public, anon, authenticated;
revoke execute on function feed_count(uuid[], boolean, text, text[], text, text[]) from public, anon, authenticated;
revoke execute on function list_matches(uuid, int, smallint, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]) from public, anon, authenticated;
revoke execute on function search_phrases(text[]) from public, anon, authenticated;
grant execute on function job_fits(text, text, text, boolean, boolean, text, text[], text, text[]) to service_role;
grant execute on function feed_jobs(int, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]) to service_role;
grant execute on function feed_count(uuid[], boolean, text, text[], text, text[]) to service_role;
grant execute on function list_matches(uuid, int, smallint, timestamptz, uuid, uuid[], boolean, text, text[], text, text[]) to service_role;
grant execute on function search_phrases(text[]) to service_role;
