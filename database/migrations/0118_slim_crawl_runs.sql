-- Discovery only asks whether a snapshot has been searched (crawl_runs.index_id); nothing reads a run's counts or when
-- it finished, and none of it is shown anywhere.
alter table crawl_runs drop column finished_at;
alter table crawl_runs drop column discovered;
alter table crawl_runs drop column inserted;
