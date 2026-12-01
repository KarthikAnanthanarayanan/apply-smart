-- Where a job is no longer counts: every linked job in Australia is a candidate, closest title first, then newest.
drop function match_candidates(uuid, text[], text, int, int);

create function match_candidates(
  p_user_id    uuid,
  p_titles     text[],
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
  where not exists (
    select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id
  )
  order by l.best_rank, j.last_updated desc
  limit p_limit;
$$;

revoke execute on function match_candidates(uuid, text[], int, int) from public, anon, authenticated;
grant execute on function match_candidates(uuid, text[], int, int) to service_role;
