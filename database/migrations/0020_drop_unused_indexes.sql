-- Indexes no query uses, which every write still pays for:
-- resumes_embedding_idx: match_vector_candidates reads one user's resume by user_id, never searching resumes by vector.
-- title_embeddings_embedding_idx: nearest_standard_titles searches standard_titles' index from each title, never this.
-- jobs_normalised_title_idx: jobs are no longer looked up by normalised title; tagging groups titles in code.
drop index if exists resumes_embedding_idx;
drop index if exists title_embeddings_embedding_idx;
drop index if exists jobs_normalised_title_idx;
