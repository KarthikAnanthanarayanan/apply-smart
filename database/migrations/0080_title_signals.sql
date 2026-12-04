-- What the match model (matchFormula.ts) reads from a job beside its embeddings, kept from what ingest reads off its
-- title and ad (withReadFacts): raw_data.title_words, the meaningful words of its title without stage and seniority
-- words; raw_data.title_field, the field its title belongs to; and raw_data.summary, one line of its role, field, level
-- and the credentials it requires (signals.ts). Scoring reads every open job's words and field, so they are columns,
-- worked out from raw_data as it's saved, and never read from the stored ad.
create function text_array(p_value jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select case when jsonb_typeof(p_value) = 'array' then array(select jsonb_array_elements_text(p_value)) end;
$$;

alter table jobs
  add column title_words text[] generated always as (text_array(raw_data->'title_words')) stored,
  add column title_field text generated always as (raw_data->>'title_field') stored;

-- jobs.summary_embedding: the embedding of raw_data.summary, null until it's embedded: its first 128 dimensions at half
-- precision (embeddings.ts), which rank jobs as the full embedding does and leave the row room to keep every embedding
-- scoring reads in it (below). Jobs with the same summary share one embedding: a saved job takes the embedding of
-- another job with its summary, as content_embedding does its content key's (0070).
alter table jobs add column summary_embedding halfvec(128);
create index jobs_summary_idx on jobs ((raw_data->>'summary'));

create function set_job_summary_embedding()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if tg_op = 'UPDATE' and new.raw_data->>'summary' is not distinct from old.raw_data->>'summary' then
    return new;
  end if;
  new.summary_embedding := (
    select j.summary_embedding
    from jobs j
    where j.raw_data->>'summary' = new.raw_data->>'summary'
      and j.summary_embedding is not null
    limit 1
  );
  return new;
end;
$$;
create trigger jobs_summary_embedding
  before insert or update of raw_data on jobs
  for each row execute function set_job_summary_embedding();

-- The summaries of jobs still without a summary embedding: all of them, or those of p_summaries, after p_after in
-- order, at most p_limit.
create function unembedded_job_summaries(p_summaries text[] default null, p_after text default null, p_limit int default null)
returns table (summary text)
language sql
stable
set search_path = public
as $$
  select distinct j.raw_data->>'summary'
  from jobs j
  where j.summary_embedding is null
    and j.raw_data ? 'summary'
    and (p_summaries is null or j.raw_data->>'summary' = any (p_summaries))
    and (p_after is null or j.raw_data->>'summary' > p_after)
  order by 1
  limit p_limit;
$$;
revoke execute on function unembedded_job_summaries(text[], text, int) from public, anon, authenticated;
grant execute on function unembedded_job_summaries(text[], text, int) to service_role;

-- Gives every job without a summary embedding whose summary is one of p_summaries that summary's embedding, from
-- p_embeddings (128-dimension vectors as text, in the same order). How many jobs got one.
create function save_job_summary_embeddings(p_summaries text[], p_embeddings text[])
returns int
language sql
set search_path = public, extensions
as $$
  with saved as (
    update jobs j
    set summary_embedding = e.embedding::halfvec
    from unnest(p_summaries, p_embeddings) as e(summary, embedding)
    where j.raw_data->>'summary' = e.summary
      and j.summary_embedding is null
    returning 1
  )
  select count(*)::int from saved;
$$;
revoke execute on function save_job_summary_embeddings(text[], text[]) from public, anon, authenticated;
grant execute on function save_job_summary_embeddings(text[], text[]) to service_role;

-- role_summaries: the summaries of the roles users choose (signals.ts: the role with the user's level and the
-- credentials they hold), each embedded once and shared by every user with that summary, as custom_titles holds their
-- titles. Scoring compares each job's summary embedding with these.
create table role_summaries (
  summary    text primary key check (summary <> ''),
  embedding  halfvec(128) not null -- as jobs.summary_embedding
);
alter table role_summaries enable row level security; -- backend only: no browser access
grant select, insert, update, delete on role_summaries to service_role;

-- jobs.seniority: the seniority its facts give, so scoring reads every open job's level without reading its stored ad.
alter table jobs add column seniority text generated always as (raw_data->'facts'->>'seniority') stored;

-- Scoring reads every open job's embeddings, title words, field and seniority, so all of them sit in the job's row,
-- never in TOAST, where each would be fetched on its own (0066 did this for title_embedding): the embeddings stored
-- whole, the rest moved out only if the row outgrows its page. The rest of the row, its stored ad above all, goes to
-- TOAST. A rewrite moves what's there already.
alter table jobs alter column content_embedding set storage plain;
alter table jobs alter column summary_embedding set storage plain;
alter table jobs alter column title_words set storage main;
alter table jobs alter column title_field set storage main;
alter table jobs alter column seniority set storage main;
update jobs set content_embedding = content_embedding::text::vector where content_embedding is not null;
