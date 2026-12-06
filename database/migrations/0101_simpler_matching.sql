-- Matching v7 (matchFormula.ts) reads a job's summary, level, stage, graduation window and place, and no longer its
-- title's words and field or the credentials its ad requires (no missing-credential cap), so their columns go, and with
-- them text_array, which only they used.
alter table jobs
  drop column title_words,
  drop column title_field,
  drop column credentials;
drop function text_array(jsonb);

-- Summaries no longer name credentials (signals.ts), so every saved one is of the old kind: each user's roles go back to
-- having no summary, which the worker works out again when it starts (fillMissingSummaries), and the old summaries'
-- embeddings go. Ingest saves every job again with its new summary (READ_VERSION).
update user_role_summaries set summary = null where summary is not null;
delete from role_summaries;
