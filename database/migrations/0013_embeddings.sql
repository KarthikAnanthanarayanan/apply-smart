-- pgvector, in Supabase's extensions schema. Embeddings are gemini-embedding-2 at 768 dimensions (unit length), compared
-- by cosine distance (<=>); similarity is 1 - distance.
create extension if not exists vector with schema extensions;

-- standard_titles.embedding: the occupation's name with its ESCO synonyms as context.
alter table standard_titles add column embedding extensions.vector(768);

-- title_embeddings: each distinct normalised job title, embedded once ever, for matching titles to standard titles.
create table title_embeddings (
  title       text primary key check (title = lower(trim(title))),
  embedding   extensions.vector(768) not null,
  embedded_at timestamptz not null default now()
);
alter table title_embeddings enable row level security; -- backend only: no browser access
grant select, insert, update, delete on title_embeddings to service_role;

-- jobs.embedding: title plus the start of the description. resumes.embedding: the parsed profile.
alter table jobs    add column embedding extensions.vector(768);
alter table resumes add column embedding extensions.vector(768);

create index standard_titles_embedding_idx  on standard_titles  using hnsw (embedding extensions.vector_cosine_ops);
create index title_embeddings_embedding_idx on title_embeddings using hnsw (embedding extensions.vector_cosine_ops);
create index jobs_embedding_idx             on jobs             using hnsw (embedding extensions.vector_cosine_ops);
create index resumes_embedding_idx          on resumes          using hnsw (embedding extensions.vector_cosine_ops);

-- title_synonyms.source: who linked the title. esco: an ESCO label (scripts/escoTitles.ts). gemini: Gemini classified it.
-- similarity: its embedding was confidently closest to the standard title. Null on rows saved before this was recorded.
alter table title_synonyms add column source text check (source in ('esco', 'gemini', 'similarity'));

-- Saves embeddings by id, as text ("[0.1,0.2,...]"), which PostgREST can send.
create function set_job_embeddings(p_ids uuid[], p_embeddings text[])
returns void
language sql
set search_path = public, extensions
as $$
  update jobs j set embedding = e.embedding::extensions.vector
  from unnest(p_ids, p_embeddings) as e (id, embedding)
  where j.id = e.id;
$$;

create function set_standard_title_embeddings(p_ids uuid[], p_embeddings text[])
returns void
language sql
set search_path = public, extensions
as $$
  update standard_titles s set embedding = e.embedding::extensions.vector
  from unnest(p_ids, p_embeddings) as e (id, embedding)
  where s.id = e.id;
$$;

-- The p_k standard titles closest to each of p_titles (those with a title_embeddings row), closest first.
create function nearest_standard_titles(p_titles text[], p_k int)
returns table (
  title             text,
  standard_title_id uuid,
  similarity        float8
)
language sql
stable
set search_path = public, extensions
as $$
  select te.title, n.id, n.similarity
  from title_embeddings te
  cross join lateral (
    select s.id, 1 - (s.embedding <=> te.embedding) as similarity
    from standard_titles s
    where s.embedding is not null
    order by s.embedding <=> te.embedding
    limit p_k
  ) n
  where te.title = any (p_titles)
  order by te.title, n.similarity desc;
$$;

-- The user's next jobs by meaning: the p_limit jobs nearest their latest parsed resume that they have no match row for,
-- then ordered jobs in their state first, then remote, then elsewhere, closest first within each.
create function match_vector_candidates(
  p_user_id uuid,
  p_state   text,
  p_limit   int
)
returns table (
  id           uuid,
  title        text,
  company_name text,
  city         text,
  state        text,
  remote       boolean,
  raw_data     jsonb,
  similarity   float8
)
language sql
stable
set search_path = public, extensions
set hnsw.iterative_scan = relaxed_order -- keeps scanning the index past jobs filtered out as already scored
as $$
  with resume as (
    select r.embedding
    from resumes r
    where r.user_id = p_user_id and r.parse_status = 'ready' and r.embedding is not null
    order by r.uploaded_at desc
    limit 1
  ),
  nearest as (
    select j.id, j.embedding <=> r.embedding as distance
    from jobs j, resume r
    where j.embedding is not null
      and not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)
    order by j.embedding <=> r.embedding
    limit p_limit
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, 1 - n.distance
  from nearest n
  join jobs j on j.id = n.id
  join companies c on c.id = j.company_id
  order by coalesce(j.state = p_state, false) desc, j.remote desc, n.distance;
$$;

-- Backend only: they write embeddings or take any user's id.
revoke execute on function set_job_embeddings(uuid[], text[])            from public, anon, authenticated;
revoke execute on function set_standard_title_embeddings(uuid[], text[]) from public, anon, authenticated;
revoke execute on function nearest_standard_titles(text[], int)          from public, anon, authenticated;
revoke execute on function match_vector_candidates(uuid, text, int)      from public, anon, authenticated;
grant execute on function set_job_embeddings(uuid[], text[])            to service_role;
grant execute on function set_standard_title_embeddings(uuid[], text[]) to service_role;
grant execute on function nearest_standard_titles(text[], int)          to service_role;
grant execute on function match_vector_candidates(uuid, text, int)      to service_role;
