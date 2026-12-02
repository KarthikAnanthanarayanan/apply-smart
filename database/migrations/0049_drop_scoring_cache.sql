-- scoring_cache goes: postings that share a scoring key are scored once per run, and a key the user already has a
-- match for is copied from job_matches.
drop table scoring_cache;
