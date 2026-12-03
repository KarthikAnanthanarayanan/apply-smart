-- Matching compares embeddings directly: every job's title and every user's title is embedded once, through the
-- titles table as a cache keyed by the normalised title, and a user's titles find their nearest jobs by cosine
-- similarity. normalise_title is the database's copy of normaliseTitle in database/queries/titles.ts: lower case,
-- trimmed, each run of whitespace one space.
create function normalise_title(p_title text)
returns text
language sql
immutable
parallel safe
as $$
  select lower(btrim(regexp_replace(p_title, '[ \t\n\r\f\v]+', ' ', 'g'), ' '));
$$;

-- jobs.title_embedding: a copy of its normalised title's embedding in titles, null until that title is embedded.
alter table jobs add column title_embedding vector(768);
create index jobs_title_embedding_idx on jobs using hnsw (title_embedding vector_cosine_ops);
create index jobs_title_key_idx on jobs (normalise_title(title));

-- A stored job takes its title's embedding from titles, so a title embedded before costs nothing.
create function set_job_title_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  new.title_embedding := (select embedding from titles where title = normalise_title(new.title));
  return new;
end;
$$;
create trigger jobs_title_embedding
  before insert or update of title on jobs
  for each row execute function set_job_title_embedding();

-- A title embedded later gives its embedding to every job with that title.
create function spread_title_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  update jobs set title_embedding = new.embedding
  where normalise_title(title) = new.title
    and title_embedding is distinct from new.embedding;
  return null;
end;
$$;
create trigger titles_spread_embedding
  after insert or update of embedding on titles
  for each row when (new.embedding is not null) execute function spread_title_embedding();

-- job_matches.matched_title: the user's normalised title that found the job, set when it's scored.
alter table job_matches add column matched_title text;

-- The open jobs nearest one of the user's titles that they have no match for, at least p_floor similar, nearest
-- first, up to p_limit. Empty while the title has no embedding.
create function title_candidates(
  p_user_id  uuid,
  p_title    text,
  p_floor    real,
  p_limit    int
)
returns table (
  id           uuid,
  title        text,
  company_name text,
  city         text,
  state        text,
  remote       boolean,
  raw_data     jsonb,
  similarity   real
)
language sql
stable
set search_path = public, extensions
set hnsw.iterative_scan = relaxed_order
as $$
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, (1 - n.distance)::real
  from (
    select j.id, j.title_embedding <=> (select t.embedding from titles t where t.title = p_title) as distance
    from jobs j
    where j.title_embedding is not null
      and not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)
    order by distance
    limit p_limit
  ) n
  join jobs j on j.id = n.id
  join companies c on c.id = j.company_id
  where 1 - n.distance >= p_floor
  order by n.distance, j.id;
$$;
revoke execute on function title_candidates(uuid, text, real, int) from public, anon, authenticated;
grant execute on function title_candidates(uuid, text, real, int) to service_role;

-- Deletes the user's matches that a removed title found, in one statement: applied ones stay, and a match a remaining
-- title reaches at least p_cutoff similar moves to the nearest such title instead. How many were deleted.
create function remove_title_matches(
  p_user_id    uuid,
  p_removed    text[],
  p_remaining  text[],
  p_cutoff     real
)
returns int
language sql
set search_path = public, extensions
as $$
  with found as (
    select m.job_id, (
      select r.title
      from titles r
      where r.title = any (p_remaining)
        and r.embedding is not null
        and 1 - (j.title_embedding <=> r.embedding) >= p_cutoff
      order by j.title_embedding <=> r.embedding, r.title
      limit 1
    ) as kept_by
    from job_matches m
    join jobs j on j.id = m.job_id
    where m.user_id = p_user_id
      and m.applied_at is null
      and m.matched_title = any (p_removed)
  ),
  moved as (
    update job_matches m
    set matched_title = f.kept_by
    from found f
    where m.user_id = p_user_id and m.job_id = f.job_id and f.kept_by is not null
    returning 1
  ),
  deleted as (
    delete from job_matches m
    using found f
    where m.user_id = p_user_id and m.job_id = f.job_id and f.kept_by is null
    returning 1
  )
  select count(*)::int from deleted;
$$;
revoke execute on function remove_title_matches(uuid, text[], text[], real) from public, anon, authenticated;
grant execute on function remove_title_matches(uuid, text[], text[], real) to service_role;

-- Stale matches keep the title that found them when they're scored again.
drop function stale_matches(uuid, int);
create function stale_matches(
  p_user_id  uuid,
  p_limit    int
)
returns table (
  id             uuid,
  title          text,
  company_name   text,
  city           text,
  state          text,
  remote         boolean,
  raw_data       jsonb,
  best_rank      int,
  previous_score smallint,
  matched_title  text
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, 0, m.match_score, m.matched_title
  from job_matches m
  join profiles p on p.id = m.user_id
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id
    and m.applied_at is null
    and m.profile_hash is distinct from p.profile_hash
  order by m.match_score desc, j.id
  limit p_limit;
$$;
revoke execute on function stale_matches(uuid, int) from public, anon, authenticated;
grant execute on function stale_matches(uuid, int) to service_role;

-- For the backfill: gives every job without one its title's cached embedding. How many were filled.
create function fill_job_title_embeddings()
returns int
language sql
set search_path = public, extensions
as $$
  with filled as (
    update jobs j
    set title_embedding = t.embedding
    from titles t
    where j.title_embedding is null
      and t.title = normalise_title(j.title)
      and t.embedding is not null
    returning 1
  )
  select count(*)::int from filled;
$$;
revoke execute on function fill_job_title_embeddings() from public, anon, authenticated;
grant execute on function fill_job_title_embeddings() to service_role;

-- For the backfill: gives each match scored before matched_title its user's title nearest the job's. How many were set.
create function fill_matched_titles()
returns int
language sql
set search_path = public, extensions
as $$
  with nearest as (
    select m.user_id, m.job_id, (
      select r.title
      from unnest(p.wanted_roles) as role(name)
      join titles r on r.title = normalise_title(role.name) and r.embedding is not null
      order by j.title_embedding <=> r.embedding, r.title
      limit 1
    ) as title
    from job_matches m
    join jobs j on j.id = m.job_id
    join profiles p on p.id = m.user_id
    where m.matched_title is null
      and j.title_embedding is not null
  ),
  filled as (
    update job_matches m
    set matched_title = n.title
    from nearest n
    where m.user_id = n.user_id and m.job_id = n.job_id and n.title is not null
    returning 1
  )
  select count(*)::int from filled;
$$;
revoke execute on function fill_matched_titles() from public, anon, authenticated;
grant execute on function fill_matched_titles() to service_role;
