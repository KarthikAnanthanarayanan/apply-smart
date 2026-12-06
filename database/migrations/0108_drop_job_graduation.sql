-- jobs.graduation (0083) was a stored copy of an ad's graduation window for the graduation-window cap, which scoring no
-- longer has. The window stays in raw_data.facts, where ingest reads it to infer a job's level.
alter table jobs drop column graduation;
