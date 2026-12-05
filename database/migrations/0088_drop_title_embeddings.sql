-- Matching no longer uses jobs' title embeddings (matchFormula.ts v5): a job's role match is its summary's similarity to
-- the user's role summaries, and the summary starts with the role. Gone with them: each job's title embedding, the
-- trigger that copied one job's to another with the same title, the functions that listed and saved them, and the
-- indexes only they used. custom_titles stays: it is the shared table of the titles users choose, each embedded once.
drop trigger jobs_title_embedding on jobs;
drop function set_job_title_embedding();
drop function unembedded_job_titles(text[]);
drop function save_job_title_embeddings(text[], text[]);
drop index jobs_unembedded_title_idx;
drop index jobs_title_key_idx;
alter table jobs drop column title_embedding;
