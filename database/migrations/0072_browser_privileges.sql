-- The browser's roles (anon, authenticated) had every privilege on every table and could run every function again,
-- granted outside the migrations. Row-level security still kept every row to the API, but the grants go back to what
-- 0002, 0022, 0024, 0025 and each function's own revoke set: a signed-in browser may read its own rows and nothing more,
-- and only the API (service_role) runs functions.
revoke all on all tables in schema public from anon, authenticated;
grant select on profiles, resumes, job_matches, companies, jobs to authenticated;

grant execute on all functions in schema public to service_role;
revoke execute on all functions in schema public from public, anon, authenticated;
