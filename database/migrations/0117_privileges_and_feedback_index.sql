-- New tables, functions and sequences get no browser grants by default: every migration had to revoke them itself
-- (0072), and jobs_set_changed_at (0102) never was. The browser only uses Supabase Auth; the server is service_role.
-- A new function is still executable by PUBLIC (only a global default could change that, and it would reach the
-- extensions' functions too), so each migration keeps revoking that itself.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
revoke all on function jobs_set_changed_at() from public, anon, authenticated;

-- job_passes uses only built-in operators, so it needs no search_path; with one Postgres can't inline it, and every
-- row of the feed, its counts and the matches lists paid a function call.
alter function job_passes(text, text, text, text[], text[], text[]) reset search_path;

-- The nightly cleanse (forgetOldFeedback) and the retrain read job_matches by feedback_at, which most rows don't have.
create index job_matches_feedback_idx on job_matches (feedback_at) where feedback_at is not null;

-- To revert:
--   drop index job_matches_feedback_idx;
--   alter function job_passes(text, text, text, text[], text[], text[]) set search_path = public;
--   grant all on function jobs_set_changed_at() to public, anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on tables to anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on functions to anon, authenticated;
--   alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated;
