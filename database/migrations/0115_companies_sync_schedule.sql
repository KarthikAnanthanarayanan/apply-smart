-- How often a company is synced (server/src/jobs/ingest/ingestJobs.ts nextSyncAt): nightly while its jobs change, every
-- 3 days once none has changed for a week, weekly once none has for 30 days or it lists none. dispatch-job-syncs queues
-- only the companies whose next_sync_at has passed. A new company is synced the next night, and every company starts
-- as just changed, so each backs off from nightly over its first week.
alter table companies add column changed_at timestamptz not null default now();
alter table companies add column next_sync_at timestamptz not null default now();
