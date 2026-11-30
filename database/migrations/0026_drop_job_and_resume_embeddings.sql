-- Jobs and resumes are no longer embedded: candidates are found by title alone and search runs in the browser.
-- Embeddings stay on standard_titles and title_embeddings, which tagging uses to link titles by similarity.
drop function if exists search_matches(uuid, text, text, int, float8);
drop function if exists match_vector_candidates(uuid, text, int);
drop function if exists set_job_embeddings(uuid[], text[]);

drop index if exists jobs_embedding_idx;
drop index if exists resumes_embedding_idx;
alter table jobs    drop column if exists embedding;
alter table resumes drop column if exists embedding;
