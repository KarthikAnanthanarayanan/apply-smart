-- Tagging reads and writes titles (0028), and a job's standard titles are joined from title_synonyms (0029).
-- Rows the old code wrote after 0028's backfill are carried over first.
insert into titles (title, embedding)
select title, embedding from title_embeddings
on conflict (title) do update set embedding = excluded.embedding where titles.embedding is null;

insert into titles (title, unmatched_at)
select u.title, u.last_tried from unmatched_titles u
where not exists (select 1 from title_synonyms s where s.title = u.title)
on conflict (title) do update set unmatched_at = excluded.unmatched_at
  where titles.unmatched_at is null or titles.unmatched_at < excluded.unmatched_at;

-- Their indexes, constraints and grants go with them; no function reads them any more.
drop table job_standard_titles;
drop table title_embeddings;
drop table unmatched_titles;
