-- jobs.search: full-text search for search_matches, dropped in 0026; search runs in the browser.
-- profiles.full_name: never written or read.
drop index if exists jobs_search_idx;
alter table jobs     drop column if exists search;
alter table profiles drop column if exists full_name;
