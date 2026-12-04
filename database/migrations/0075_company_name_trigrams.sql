-- loadOwnPostingKeys matches a company's name against every job's company_name ignoring case (ilike), once for each
-- company on a board that lists other employers' jobs (JobAdder's agencies). With no index that could serve it, each
-- read the whole jobs table: over a minute on production's small instance during a night's syncs. A trigram index
-- serves ilike.
create extension if not exists pg_trgm with schema extensions;
create index jobs_company_name_trgm_idx on jobs using gin (company_name extensions.gin_trgm_ops);
