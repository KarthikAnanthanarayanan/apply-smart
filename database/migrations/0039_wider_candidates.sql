-- Every rank of the user's roles' standard titles at once, plus jobs whose title is the user's role word for word, or
-- (from the embeddings cached in titles) at least 0.85 similar to it while it has no standard title yet. Closest
-- first: a standard title's rank, 1 for the same title, 3 for a similar one; then newest.
drop function match_candidates(uuid, text[], int, int);

create function match_candidates(
  p_user_id    uuid,
  p_titles     text[],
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
set search_path = public, extensions
as $$
  with wanted as (
    select standard_title_id, min(rank) as rank
    from title_synonyms
    where title = any (p_titles)
    group by standard_title_id
  ),
  linked as (
    select j.id as job_id, w.rank::int as rank
    from wanted w
    join title_synonyms ts using (standard_title_id)
    join jobs j on j.normalised_title = ts.title
    union all
    select j.id, 1
    from jobs j
    where j.normalised_title = any (p_titles)
    union all
    select j.id, 3
    from titles role
    join titles t on t.embedding is not null
      and t.title <> role.title
      and 1 - (t.embedding <=> role.embedding) >= 0.85
    join jobs j on j.normalised_title = t.title
    where role.title = any (p_titles)
      and role.embedding is not null
      and not exists (select 1 from title_synonyms ts where ts.title = t.title)
  ),
  best as (
    select job_id, min(rank) as best_rank
    from linked
    group by job_id
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, b.best_rank
  from best b
  join jobs j on j.id = b.job_id
  join companies c on c.id = j.company_id
  where not exists (
    select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id
  )
  order by b.best_rank, j.last_updated desc, j.id
  limit p_limit;
$$;

revoke execute on function match_candidates(uuid, text[], int) from public, anon, authenticated;
grant execute on function match_candidates(uuid, text[], int) to service_role;
