-- unembedded_job_titles and unembedded_job_contents, which each sync calls for the jobs it saved, are SQL functions:
-- Postgres plans their bodies without the arguments' values, so "no keys, or these keys" read every job through the
-- title and content key indexes. On production's small instance, with a night's syncs calling them at once, that took
-- longer than a minute. These indexes hold only the jobs still without an embedding, a few after each sync, so either
-- function reads just those.
create index jobs_unembedded_title_idx on jobs (lower(regexp_replace(trim(title), '\s+', ' ', 'g')))
  where title_embedding is null;
create index jobs_unembedded_content_idx on jobs ((raw_data->>'content_key'), id)
  where content_embedding is null and raw_data ? 'content_key';
