-- Ingestion records when a company last listed an Australian job and how many nights in a row its fetch failed,
-- so the nightly cleanse can delete companies that stopped hiring in Australia or whose board is gone.
-- Existing companies start their 30 days now, as a new company does when discovery saves it.
alter table companies add column last_au_job_at timestamptz not null default now();
alter table companies add column fetch_failures integer not null default 0 check (fetch_failures >= 0);
create index companies_last_au_job_at_idx on companies (last_au_job_at);

-- When a job was first saved, for the health report's jobs added since the last report.
alter table jobs add column created_at timestamptz not null default now();
create index jobs_created_at_idx on jobs (created_at);

-- Small key-value state the worker keeps between runs: the last Common Crawl index processed, the last health report.
create table settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

alter table settings enable row level security; -- backend only: no browser access
grant select, insert, update, delete on settings to service_role;
