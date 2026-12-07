-- The trigram index on jobs.company_name served only the JobAdder own-postings check, which went with the rest of the
-- cross-board deduplication.
drop index jobs_company_name_trgm_idx;
