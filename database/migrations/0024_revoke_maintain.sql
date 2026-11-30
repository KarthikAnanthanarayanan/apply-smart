-- Postgres 17's MAINTAIN (VACUUM, ANALYZE, REINDEX, LOCK TABLE) came with Supabase's default privileges too, on every
-- table, for the browser roles. Like TRUNCATE in 0022, nothing they do needs it.
revoke maintain on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke maintain on tables from anon, authenticated;
