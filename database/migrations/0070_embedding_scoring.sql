-- Matches are graded by a fixed formula over embeddings instead of Gemini: how close a job's title is to the user's
-- titles, and how close its ad is to their profile, both worked out here so no vector leaves the database. The notes
-- Gemini wrote with each score go, and so does the daily cap on re-scoring runs, which only rationed Gemini requests.

-- jobs.content_embedding: the embedding of the job's title with its duties and requirements (its ad's content), null
-- until it's embedded or when the ad has no text. raw_data.content_key is the hash of that text: a job takes the
-- embedding of another job with the same key, so an ad posted many times is embedded once. Unlike title_embedding it
-- stays out of the row (TOAST): it's read only for the jobs a user's run grades, and kept in the row it would double
-- the width title_candidates scans.
alter table jobs add column content_embedding vector(768);
create index jobs_content_key_idx on jobs ((raw_data->>'content_key'));

-- A saved job takes the embedding of another job with its content key. A save that keeps the key keeps the embedding.
create function set_job_content_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if tg_op = 'UPDATE' and new.raw_data->>'content_key' is not distinct from old.raw_data->>'content_key' then
    return new;
  end if;
  new.content_embedding := (
    select j.content_embedding
    from jobs j
    where j.raw_data->>'content_key' = new.raw_data->>'content_key'
      and j.content_embedding is not null
    limit 1
  );
  return new;
end;
$$;
create trigger jobs_content_embedding
  before insert or update of raw_data on jobs
  for each row execute function set_job_content_embedding();

-- One job for each content key still without an embedding, its text rebuilt from the job: all of them, or those of
-- p_keys, after p_after in key order, at most p_limit.
create function unembedded_job_contents(p_keys text[] default null, p_after text default null, p_limit int default null)
returns table (content_key text, title text, raw_data jsonb)
language sql
stable
set search_path = public
as $$
  select distinct on (j.raw_data->>'content_key') j.raw_data->>'content_key', j.title, j.raw_data
  from jobs j
  where j.content_embedding is null
    and j.raw_data ? 'content_key'
    and (p_keys is null or j.raw_data->>'content_key' = any (p_keys))
    and (p_after is null or j.raw_data->>'content_key' > p_after)
  order by j.raw_data->>'content_key', j.id
  limit p_limit;
$$;
revoke execute on function unembedded_job_contents(text[], text, int) from public, anon, authenticated;
grant execute on function unembedded_job_contents(text[], text, int) to service_role;

-- Gives every job without a content embedding whose content key is one of p_keys that key's embedding, from
-- p_embeddings (vectors as text, in the same order). How many jobs got one.
create function save_job_content_embeddings(p_keys text[], p_embeddings text[])
returns int
language sql
set search_path = public, extensions
as $$
  with saved as (
    update jobs j
    set content_embedding = e.embedding::vector
    from unnest(p_keys, p_embeddings) as e(content_key, embedding)
    where j.raw_data->>'content_key' = e.content_key
      and j.content_embedding is null
    returning 1
  )
  select count(*)::int from saved;
$$;
revoke execute on function save_job_content_embeddings(text[], text[]) from public, anon, authenticated;
grant execute on function save_job_content_embeddings(text[], text[]) to service_role;

-- profiles.profile_embedding: the embedding of the profile's text (level, education, skills, roles held, projects),
-- saved with profile_hash, which is now the hash of that text. Null until it's embedded, and while a changed profile
-- waits for its new one. Every match graded before this has a hash of the old kind, so it counts as stale and is
-- graded again on its user's next run. profiles.shortlist_size: how many jobs the user's current or last scoring run
-- grades.
alter table profiles
  add column profile_embedding vector(768),
  add column shortlist_size int;

-- Gemini's notes on each match, and the count of re-scoring runs each user started a day.
alter table job_matches drop column gemini_reasons, drop column gemini_checks;
drop function claim_rescore_run(uuid, date, int);
alter table profiles drop column rescore_day, drop column rescore_count;

-- Every job at least p_cutoff similar to the title, and at least its p_least nearest whatever their similarity, nearest
-- first, each saying whether the user has a match for it. Jobs they have a match for count towards p_least, so a
-- user's titles pick the same jobs each run and a run grades only the ones new to them.
drop function title_candidates(uuid, text, real, int);
create function title_candidates(
  p_user_id  uuid,
  p_title    text,
  p_cutoff   real,
  p_least    int
)
returns table (
  id          uuid,
  similarity  real,
  graded      boolean
)
language sql
stable
set search_path = public, extensions
as $$
  with target as (
    select embedding from custom_titles where title = p_title
  ),
  ranked as materialized (
    select j.id, j.title_embedding <=> t.embedding as distance
    from jobs j, target t
    where j.title_embedding is not null
  ),
  nearest as (
    select r.id, r.distance
    from (select r.*, row_number() over (order by r.distance, r.id) as place from ranked r) r
    where r.place <= p_least or 1 - r.distance >= p_cutoff
  )
  select n.id, (1 - n.distance)::real, exists (select 1 from job_matches m where m.user_id = p_user_id and m.job_id = n.id)
  from nearest n
  order by n.distance, n.id;
$$;
revoke execute on function title_candidates(uuid, text, real, int) from public, anon, authenticated;
grant execute on function title_candidates(uuid, text, real, int) to service_role;

-- The jobs of the user's matches graded with a profile hash other than p_hash, applied ones included.
drop function stale_matches(uuid, int);
create function stale_matches(p_user_id uuid, p_hash text)
returns setof uuid
language sql
stable
set search_path = public
as $$
  select m.job_id from job_matches m where m.user_id = p_user_id and m.profile_hash is distinct from p_hash order by m.job_id;
$$;
revoke execute on function stale_matches(uuid, text) from public, anon, authenticated;
grant execute on function stale_matches(uuid, text) to service_role;

-- What grading these jobs for the user needs: title_fit, the cosine similarity of the job's title to the nearest of
-- the user's titles (matched_title); profile_fit, that of the job's content to the user's profile, null while either
-- has no embedding; and the facts read from its ad. A job without a title embedding, or for a user none of whose
-- titles is embedded, is left out.
create function match_fits(p_user_id uuid, p_job_ids uuid[])
returns table (
  job_id         uuid,
  title_fit      real,
  matched_title  text,
  profile_fit    real,
  facts          jsonb
)
language sql
stable
set search_path = public, extensions
as $$
  with profile as (
    select p.wanted_roles, p.profile_embedding from profiles p where p.id = p_user_id
  ),
  titles as (
    select distinct c.title, c.embedding
    from profile p
    cross join lateral unnest(p.wanted_roles) as role(name)
    join custom_titles c on c.title = normalise_title(role.name)
  )
  select j.id, (1 - best.distance)::real, best.title, (1 - (j.content_embedding <=> p.profile_embedding))::real,
         j.raw_data->'facts'
  from jobs j
  cross join profile p
  cross join lateral (
    select t.title, j.title_embedding <=> t.embedding as distance
    from titles t
    order by 2, t.title
    limit 1
  ) best
  where j.id = any (p_job_ids)
    and j.title_embedding is not null;
$$;
revoke execute on function match_fits(uuid, uuid[]) from public, anon, authenticated;
grant execute on function match_fits(uuid, uuid[]) to service_role;

-- The matches lists return each job's facts, for the blockers the API works out, instead of Gemini's notes.
drop function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]);
create function list_matches(
  p_user_id           uuid,
  p_limit             int,
  p_view              text default 'open',
  p_after_score       smallint default null,
  p_after_scored_at   timestamptz default null,
  p_after_applied_at  timestamptz default null,
  p_after_job_id      uuid default null,
  p_words             text[] default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  apply_url       text,
  last_updated    timestamptz,
  match_score     smallint,
  facts           jsonb,
  scored_at       timestamptz,
  applied_at      timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url, j.last_updated,
         m.match_score, j.raw_data->'facts', m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from job_matches m
  join jobs j on j.id = m.job_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null
          when 'yours' then m.applied_at is null
          else false
        end
    and (p_view = 'applied' or p_after_job_id is null
         or (m.match_score, m.scored_at, m.job_id) < (p_after_score, p_after_scored_at, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           case when p_view <> 'applied' then m.scored_at end desc,
           m.job_id desc
  limit p_limit;
$$;
revoke execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
grant execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) to service_role;
