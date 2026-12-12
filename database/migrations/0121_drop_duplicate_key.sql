-- No job deduplication: every posting a board lists is stored, keyed by (company_id, board_job_id).
alter table jobs drop column duplicate_key;
