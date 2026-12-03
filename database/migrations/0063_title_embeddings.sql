-- Matching compares embeddings directly: every job's title and every title users choose is embedded, and a user's
-- titles find their nearest jobs by cosine similarity. Each job keeps its own title's embedding, copied from a job with
-- the same normalised title when there is one, so a title is embedded once. normalise_title is the database's copy of
-- normaliseTitle in database/queries/titles.ts: spaces trimmed, each run of whitespace one space, lower case. jobs.title
-- is never changed: identical titles are found through an index on this expression.
create function normalise_title(p_title text)
returns text
language sql
immutable
parallel safe
as $$
  select lower(regexp_replace(trim(p_title), '\s+', ' ', 'g'));
$$;

-- jobs.title_embedding: the embedding of the job's normalised title, null until it's embedded. The titles cache
-- already holds most of them; it's dropped later, so its embeddings are copied first.
alter table jobs add column title_embedding vector(768);
update jobs j
set title_embedding = t.embedding
from titles t
where t.title = normalise_title(j.title)
  and t.embedding is not null;
create index jobs_title_embedding_idx on jobs using hnsw (title_embedding vector_cosine_ops);
create index jobs_title_key_idx on jobs (lower(regexp_replace(trim(title), '\s+', ' ', 'g')));

-- A stored job takes the embedding of another job with its normalised title, so a title seen before costs nothing.
-- A changed title that normalises the same keeps its embedding.
create function set_job_title_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if tg_op = 'UPDATE' and normalise_title(new.title) = normalise_title(old.title) then
    return new;
  end if;
  new.title_embedding := (
    select j.title_embedding
    from jobs j
    where normalise_title(j.title) = normalise_title(new.title)
      and j.title_embedding is not null
    limit 1
  );
  return new;
end;
$$;
create trigger jobs_title_embedding
  before insert or update of title on jobs
  for each row execute function set_job_title_embedding();

-- custom_titles: the titles users choose, normalised, each embedded once and shared by every user who chose it.
create table custom_titles (
  title      text primary key check (title = normalise_title(title) and title <> ''),
  embedding  vector(768) not null,
  created_at timestamptz not null default now()
);
alter table custom_titles enable row level security; -- backend only: no browser access
grant select, insert, update, delete on custom_titles to service_role;

-- Users' current titles the titles cache embedded. npm run backfill:title-embeddings embeds the rest.
insert into custom_titles (title, embedding)
select distinct r.title, t.embedding
from profiles p
cross join lateral unnest(p.wanted_roles) as role(name)
cross join lateral (select normalise_title(role.name) as title) r
join titles t on t.title = r.title
where r.title <> ''
  and t.embedding is not null
on conflict (title) do nothing;

-- job_matches.matched_title: the user's normalised title that found the job, set when it's scored.
alter table job_matches add column matched_title text;

-- The open jobs one of the user's titles finds that they have no match for, nearest first: every one at least
-- p_cutoff similar, and at least its p_least nearest whatever their similarity. Empty while the title has no embedding.
create function title_candidates(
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
  remote       boolean,
  raw_data     jsonb,
  similarity   real
)
language sql
stable
set search_path = public, extensions
set hnsw.iterative_scan = relaxed_order
as $$
  with target as (
    select embedding from custom_titles where title = p_title
  ),
  open as (
    select j.id, j.title_embedding
    from jobs j
    where j.title_embedding is not null
      and not exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id)
  ),
  nearest as (
    (
      select o.id, o.title_embedding <=> t.embedding as distance
      from open o, target t
      order by distance
      limit p_least
    )
    union
    select o.id, o.title_embedding <=> t.embedding
    from open o, target t
    where 1 - (o.title_embedding <=> t.embedding) >= p_cutoff
  )
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, (1 - n.distance)::real
  from nearest n
  join jobs j on j.id = n.id
  join companies c on c.id = j.company_id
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
      from custom_titles r
      where r.title = any (p_remaining)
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

-- Stale matches keep the title that found them when they're scored again, and have no rank. A null p_limit returns
-- them all.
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
  previous_score smallint,
  matched_title  text
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data, m.match_score, m.matched_title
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

-- The normalised titles of jobs still without an embedding: all of them, or those of p_titles.
create function unembedded_job_titles(p_titles text[] default null)
returns table (title text)
language sql
stable
set search_path = public, extensions
as $$
  select distinct normalise_title(j.title)
  from jobs j
  where j.title_embedding is null
    and (p_titles is null or normalise_title(j.title) = any (p_titles))
  order by 1;
$$;
revoke execute on function unembedded_job_titles(text[]) from public, anon, authenticated;
grant execute on function unembedded_job_titles(text[]) to service_role;

-- Gives every job without an embedding whose normalised title is one of p_titles that title's embedding, from
-- p_embeddings (vectors as text, in the same order). How many jobs got one.
create function save_job_title_embeddings(p_titles text[], p_embeddings text[])
returns int
language sql
set search_path = public, extensions
as $$
  with saved as (
    update jobs j
    set title_embedding = e.embedding::vector
    from unnest(p_titles, p_embeddings) as e(title, embedding)
    where normalise_title(j.title) = e.title
      and j.title_embedding is null
    returning 1
  )
  select count(*)::int from saved;
$$;
revoke execute on function save_job_title_embeddings(text[], text[]) from public, anon, authenticated;
grant execute on function save_job_title_embeddings(text[], text[]) to service_role;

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
      join custom_titles r on r.title = normalise_title(role.name)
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
