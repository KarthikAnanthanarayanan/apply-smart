-- Matching v8's titleMatch (matchFormula.ts) compares the role a job's title names with each of the user's roles: both
-- as summaries read them (signals.ts: jobTitleText, roleTitleText), each embedded once in title_embeddings for every job
-- and role with it. A job's is read from raw_data like its level, so scoring reads no TOAST.
alter table jobs add column clean_title text generated always as (raw_data ->> 'clean_title') stored;

create table title_embeddings (
  title     text primary key,
  embedding extensions.halfvec(128) not null
);
alter table title_embeddings enable row level security;
revoke all on title_embeddings from anon, authenticated;
grant select, insert, update, delete on title_embeddings to service_role;

-- Every user's roles go back to having no summary, so the worker prepares them again when it starts
-- (fillMissingSummaries), embedding their titles; their summaries are already in role_summaries.
update user_role_summaries set summary = null where summary is not null;
