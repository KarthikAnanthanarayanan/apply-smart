-- title_synonyms.rank: how closely the standard title matches the title, 1 being closest. Already in use by the
-- title tagger; recorded here so a fresh database has it.
alter table title_synonyms add column if not exists rank smallint not null default 1;

-- match_candidates now takes the user's role titles and the widest synonym rank to include, instead of standard
-- title ids. scoreMatches widens p_max_rank from 1 until it has p_limit jobs.
drop function if exists match_candidates(uuid, uuid[], text, int);

-- The user's next jobs to score: linked through a synonym of one of p_titles with rank <= p_max_rank, in p_state or
-- remote, with no match row for the user. Closest rank first, so widening never pushes out a closer job, then jobs
-- in the user's state, then remote, then newest.
create function match_candidates(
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
    select jst.job_id, min(w.rank) as best_rank
    from job_standard_titles jst
    join wanted w using (standard_title_id)
    group by jst.job_id
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, l.best_rank::int
  from linked l
  join jobs j on j.id = l.job_id
  join companies c on c.id = j.company_id
  where (j.remote or j.state = p_state)
    and not exists (
      select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id
    )
  order by l.best_rank, coalesce(j.state = p_state, false) desc, j.remote desc, j.last_updated desc
  limit p_limit;
$$;

-- Backend only: it takes any user's id.
revoke execute on function match_candidates(uuid, text[], text, int, int) from public, anon, authenticated;
grant execute on function match_candidates(uuid, text[], text, int, int) to service_role;
