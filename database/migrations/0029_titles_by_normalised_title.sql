-- match_candidates: a job's standard titles are its normalised title's title_synonyms rows (0028), so a title linked
-- later links every job with it at once, and a changed link changes theirs.
create or replace function match_candidates(
  p_user_id    uuid,
  p_titles     text[],
  p_state      text,
  p_max_rank   int,
  p_limit      int
)
returns table (
  id           uuid,
  title        text,
  company_name text,
  city         text,
  state        text,
  remote       boolean,
  raw_data     jsonb,
  best_rank    int
)
language sql
stable
set search_path = public
as $$
  with wanted as (
    select standard_title_id, min(rank) as rank
    from title_synonyms
    where title = any (p_titles) and rank <= p_max_rank
    group by standard_title_id
  ),
  linked as (
    select j.id as job_id, min(w.rank) as best_rank
    from wanted w
    join title_synonyms ts using (standard_title_id)
    join jobs j on j.normalised_title = ts.title
    group by j.id
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, l.best_rank::int
  from linked l
  join jobs j on j.id = l.job_id
  join companies c on c.id = j.company_id
  where (j.remote or j.state = p_state or j.state is null)
    and not exists (
      select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id
    )
  order by l.best_rank, coalesce(j.state = p_state, false) desc, j.remote desc, j.last_updated desc
  limit p_limit;
$$;

-- nearest_standard_titles: the p_k standard titles closest to each of p_titles that has an embedding in titles, closest
-- first.
create or replace function nearest_standard_titles(p_titles text[], p_k int)
returns table (
  title             text,
  standard_title_id uuid,
  similarity        float8
)
language sql
stable
set search_path = public, extensions
as $$
  select t.title, n.id, n.similarity
  from titles t
  cross join lateral (
    select s.id, 1 - (s.embedding <=> t.embedding) as similarity
    from standard_titles s
    where s.embedding is not null
    order by s.embedding <=> t.embedding
    limit p_k
  ) n
  where t.title = any (p_titles) and t.embedding is not null
  order by t.title, n.similarity desc;
$$;

-- The distinct normalised job titles with no title_synonyms row, leaving out those Gemini found no standard title for
-- since p_unmatched_since, each with when Gemini last found none (null if never).
create function untagged_titles(p_unmatched_since timestamptz)
returns table (
  title        text,
  unmatched_at timestamptz
)
language sql
stable
set search_path = public
as $$
  select distinct j.normalised_title, t.unmatched_at
  from jobs j
  left join titles t on t.title = j.normalised_title
  where j.normalised_title <> ''
    and not exists (select 1 from title_synonyms s where s.title = j.normalised_title)
    and (t.unmatched_at is null or t.unmatched_at < p_unmatched_since)
  order by j.normalised_title;
$$;

-- Jobs whose normalised title has at least one standard title, for the health report.
create function count_linked_jobs()
returns bigint
language sql
stable
set search_path = public
as $$
  select count(*)
  from jobs j
  where exists (select 1 from title_synonyms s where s.title = j.normalised_title);
$$;

-- Backend only, like the other tagging functions.
revoke execute on function untagged_titles(timestamptz) from public, anon, authenticated;
revoke execute on function count_linked_jobs()          from public, anon, authenticated;
grant execute on function untagged_titles(timestamptz) to service_role;
grant execute on function count_linked_jobs()          to service_role;
