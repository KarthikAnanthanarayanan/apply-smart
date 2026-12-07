-- Companies are no longer deleted for listing no Australian job for 30 days (server/src/maintenance/cleanseData.ts),
-- so nothing reads when one last did. Its index goes with it.
alter table companies drop column last_au_job_at;
