create or replace function match_candidates(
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
