-- Supabase's default privileges gave the browser roles TRUNCATE, TRIGGER and REFERENCES on every table. RLS doesn't
-- apply to TRUNCATE, and nothing needs the others; 0002 and 0008 grant what the browser does need.
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
-- And for tables created later by the role that runs these migrations.
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
