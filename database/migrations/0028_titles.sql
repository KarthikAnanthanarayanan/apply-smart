-- titles: one row per normalised title tagging has seen, replacing title_embeddings and unmatched_titles (dropped once
-- the code reads this). embedding: made once ever, for linking the title by similarity. unmatched_at: when Gemini last
-- found no standard title for it; tagging skips it for a week after, and cleansing forgets it after 30 days.
create table titles (
  title        text primary key check (title = lower(trim(title))),
  embedding    extensions.vector(768),
  unmatched_at timestamptz
);
alter table titles enable row level security; -- backend only: no browser access
grant select, insert, update, delete on titles to service_role;

insert into titles (title, embedding, unmatched_at)
select title, e.embedding, u.last_tried
from title_embeddings e
full join unmatched_titles u using (title);

-- jobs.normalised_title: the title as title_synonyms stores it (normaliseTitle), so a job's standard titles are its
-- normalised title's title_synonyms rows, joined at query time. title_synonyms_standard_title_id_idx (0004) serves the
-- join from the other side.
alter table jobs add column normalised_title text generated always as (lower(trim(title))) stored;
create index jobs_normalised_title_idx on jobs (normalised_title);
