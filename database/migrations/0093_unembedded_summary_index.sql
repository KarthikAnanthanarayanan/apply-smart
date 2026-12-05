-- unembedded_job_summaries (0080) runs after each company's sync, for the summaries just saved. It's a function with
-- its own search_path, so it isn't inlined and its plan is cached generic after a few calls, and a generic plan can't
-- use jobs_summary_idx for "p_summaries is null or summary = any (p_summaries)": every call scanned the whole jobs table,
-- which on production's disk took longer than the API's statement timeout. This index holds only the jobs waiting for a
-- summary embedding, as jobs_unembedded_content_idx (0070) does for ad embeddings, so every plan reads just those.
create index jobs_unembedded_summary_idx on jobs ((raw_data->>'summary')) where summary_embedding is null and raw_data ? 'summary';
