-- How and on what terms a job is worked, and when the employer published it, read from each board's own fields at
-- ingest (server/src/jobs/metadata.ts). Null when the board doesn't say: nothing is guessed.
-- remote stays for what already reads it, and must agree with work_mode whenever work_mode is known.

alter table jobs
  add column work_mode text check (work_mode in ('on_site', 'hybrid', 'remote')),
  add column employment_type text check (employment_type in ('internship', 'graduate', 'full_time', 'part_time', 'contract', 'casual')),
  add column posted_at timestamptz,
  add constraint jobs_remote_matches_work_mode check (remote = (work_mode = 'remote'));

-- The freshest jobs: order by posted_at desc nulls last.
create index jobs_posted_at_idx on jobs (posted_at desc nulls last);
