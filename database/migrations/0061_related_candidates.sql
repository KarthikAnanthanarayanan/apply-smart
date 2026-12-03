-- Every user gets at least 100 jobs scored: when the jobs linked to their own roles fall short, scoring tops up with
-- unscored jobs from the standard titles closest to their roles' standard titles (by the standard titles' embeddings),
-- nearest first. Only the 50 nearest standard titles are looked at; a role without a standard title widens nothing.
create function related_candidates(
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
  with own as (
    select distinct standard_title_id as id from title_synonyms where title = any (p_titles)
  ),
  centres as (
    select st.embedding from standard_titles st join own using (id) where st.embedding is not null
  ),
  related as (
    select st.id, min(st.embedding <=> c.embedding) as distance
    from standard_titles st
    cross join centres c
    where st.embedding is not null
      and st.id not in (select id from own)
    group by st.id
    order by distance
    limit 50
  ),
  linked as (
    select j.id as job_id, min(r.distance) as distance
    from related r
    join title_synonyms ts on ts.standard_title_id = r.id
    join jobs j on j.normalised_title = ts.title
    group by j.id
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, 100 + round(l.distance * 1000)::int
  from linked l
  join jobs j on j.id = l.job_id
  join companies c on c.id = j.company_id
  where not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)
    and not exists (select 1 from title_synonyms ts join own on own.id = ts.standard_title_id where ts.title = j.normalised_title)
    and j.normalised_title <> all (p_titles)
  order by l.distance, j.last_updated desc, j.id
  limit p_limit;
$$;
revoke execute on function related_candidates(uuid, text[], int) from public, anon, authenticated;
grant execute on function related_candidates(uuid, text[], int) to service_role;
