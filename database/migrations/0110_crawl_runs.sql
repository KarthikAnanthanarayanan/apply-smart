-- The Common Crawl snapshots weekly discovery has finished searching (server/src/jobs/discovery/discoverCompanies.ts),
-- so a run whose newest snapshot is already here stops before querying the index or fetching any board. A row is
-- saved only when a run finishes, so a failed run searches the same snapshot again.
create table crawl_runs (
  index_id    text primary key check (index_id ~ '^CC-MAIN-\d{4}-\d{2}$'),
  finished_at timestamptz not null default now(),
  discovered  int not null check (discovered >= 0),
  inserted    int not null check (inserted >= 0)
);
alter table crawl_runs enable row level security; -- backend only: no browser access
revoke all on crawl_runs from anon, authenticated;
grant select, insert on crawl_runs to service_role;
