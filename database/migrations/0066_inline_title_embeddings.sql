-- title_candidates timed out on live (over 8 seconds a title, three titles at once): it compared every job's embedding
-- twice, and each 3 KB embedding was fetched from TOAST on its own. Embeddings now sit in the job's row, each is
-- compared once, and only the jobs picked are read in full. The comparison stays exact; the HNSW index, which no query
-- used (an exact scan finds every job at the cut-off, an approximate one can miss some), goes.

-- Dropped first, so the rewrite below doesn't insert every embedding into it again.
drop index jobs_title_embedding_idx;

-- Kept in the row, never moved to TOAST. A rewrite moves the embeddings already there.
alter table jobs alter column title_embedding set storage plain;
update jobs set title_embedding = title_embedding::text::vector where title_embedding is not null;

-- Same arguments, columns and rows as 0063's: every job at least p_cutoff similar, and at least the p_least nearest.
create or replace function title_candidates(
  p_user_id  uuid,
  p_title    text,
  p_cutoff   real,
  p_least    int
)
returns table (
  id           uuid,
  title        text,
  company_name text,
  city         text,
  state        text,
  raw_data     jsonb,
  similarity   real
)
language sql
stable
set search_path = public, extensions
as $$
  with target as (
    select embedding from custom_titles where title = p_title
  ),
  open as materialized (
    select j.id, j.title_embedding <=> t.embedding as distance
    from jobs j, target t
    where j.title_embedding is not null
      and not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)
  ),
  nearest as materialized (
    select o.id, o.distance
    from (select o.*, row_number() over (order by o.distance, o.id) as place from open o) o
    where o.place <= p_least or 1 - o.distance >= p_cutoff
  )
  select j.id, j.title, c.name, j.city, j.state, j.raw_data, (1 - n.distance)::real
  from nearest n
  cross join lateral (select * from jobs j where j.id = n.id) j
  join companies c on c.id = j.company_id
  order by n.distance, j.id;
$$;
