-- When a company's board first listed no open job while its jobs were stored (server/src/jobs/ingest/ingestJobs.ts):
-- an empty listing can be the board's fault (an outage, a changed format), so its jobs stay up that night and are
-- deleted only when the next listing is empty too. Null while the board lists jobs.
alter table companies add column emptied_at timestamptz;
