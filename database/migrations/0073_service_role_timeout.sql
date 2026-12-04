-- The worker's heaviest reads (title_candidates compares a title with every job's title embedding) go through the Data
-- API as service_role, which inherited the authenticator's 8s statement timeout: on production's small instance one scan
-- can take longer. service_role, used only by the API and worker, gets a minute; the browser's roles keep theirs.
alter role service_role set statement_timeout = '60s';
notify pgrst, 'reload config';
