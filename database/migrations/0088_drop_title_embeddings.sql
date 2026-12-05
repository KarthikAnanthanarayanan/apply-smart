-- Matching no longer uses title embeddings (matchFormula.ts v5): a job's role match is its summary's similarity to the
-- user's role summaries, and the summary starts with the role. Gone with them: the table of the titles users chose
-- (custom_titles), each job's title embedding, the trigger that copied one job's to another with the same title, the
-- functions that listed and saved them, and the indexes and title key only they used.
drop trigger jobs_title_embedding on jobs;
drop function set_job_title_embedding();
drop function unembedded_job_titles(text[]);
drop function save_job_title_embeddings(text[], text[]);
drop index jobs_unembedded_title_idx;
drop index jobs_title_key_idx;
alter table jobs drop column title_embedding;
drop table custom_titles;
drop function normalise_title(text);
