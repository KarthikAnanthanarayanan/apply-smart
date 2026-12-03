-- Brings public to the lean schema: what the code reads or writes stays, everything else goes. Safe to run on a
-- database at any point from 0060 on: each step is a no-op where it's already done.
--
-- The one column kept beyond the agreed list is profiles.rescore_count: claim_rescore_run counts on-demand re-scoring
-- runs in it to hold them to MAX_RESCORE_RUNS_PER_DAY, which rescore_day alone can't.

-- Added where a database is missing them (0063).
create or replace function normalise_title(p_title text)
returns text
language sql
immutable
parallel safe
as $$
  select lower(regexp_replace(trim(p_title), '\s+', ' ', 'g'));
$$;

alter table jobs add column if not exists title_embedding vector(768);
alter table jobs alter column title_embedding set storage plain;
create index if not exists jobs_title_key_idx on jobs (lower(regexp_replace(trim(title), '\s+', ' ', 'g')));
alter table job_matches add column if not exists matched_title text;

create table if not exists custom_titles (
  title      text primary key check (title = normalise_title(title) and title <> ''),
  embedding  vector(768) not null,
  created_at timestamptz not null default now()
);
alter table custom_titles enable row level security; -- backend only: no browser access
grant select, insert, update, delete on custom_titles to service_role;

-- Standard titles, their synonyms and ranks, and the titles cache: matching compares embeddings directly (0063).
drop function if exists match_candidates(uuid, text[], int);
drop function if exists related_candidates(uuid, text[], int);
drop function if exists remove_role_matches(uuid, text[], text[]);
drop function if exists untagged_titles(timestamptz);
drop function if exists nearest_standard_titles(text[], int);
drop table if exists title_synonyms;
drop table if exists standard_titles;
drop table if exists titles;

-- Columns nothing reads or writes: jobs carry work_mode = 'remote' and their title's embedding, and profiles no
-- longer hold a location.
alter table jobs drop column if exists normalised_title;
alter table jobs drop column if exists remote;
alter table profiles drop column if exists city;
alter table profiles drop column if exists state;

-- Nothing filters or sorts jobs by last_updated alone: the feed sorts on coalesce(posted_at, ...) first.
drop index if exists jobs_last_updated_idx;
