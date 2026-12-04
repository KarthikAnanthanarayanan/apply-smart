-- What nothing uses any more, found by the column-by-column audit that came with Google and Microsoft sign-in. Every
-- column of the app's tables still has a job, so none is dropped here.

-- match_fits and title_candidates: only their own tests called them once the shortlist SQL (shortlist.ts) replaced them.
drop function match_fits(uuid, uuid[]);
drop function title_candidates(uuid, text, real, integer);

-- The browser reads only its own matches, through Realtime (useLiveScoring.ts). Its profile, its resumes, companies and
-- jobs reach it through the API, which reads them as service_role, so their read policies and grants (0072) go.
drop policy "own profile: read" on profiles;
drop policy "own resumes: read" on resumes;
drop policy "companies: read" on companies;
drop policy "jobs: read" on jobs;
revoke select on profiles, resumes, companies, jobs from authenticated;

-- 0080's table and functions kept Supabase's default grants to the browser's roles, which only the API needs.
revoke all on role_summaries from anon, authenticated;
revoke execute on function text_array(jsonb), set_job_summary_embedding() from public, anon, authenticated;
grant execute on function text_array(jsonb), set_job_summary_embedding() to service_role;

-- A Prosple job is one whose company is the Prosple board (loadListedJobIds), so its stored data no longer says so too.
update jobs set raw_data = raw_data - 'source' where raw_data ? 'source';
