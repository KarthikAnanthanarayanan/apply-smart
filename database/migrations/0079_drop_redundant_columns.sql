-- Columns nothing reads or writes since 0078 and the code with it:
-- profiles.last_scoring_ok: whether a save should queue a failed run again is now the state of the user's newest
--   score-matches job in pg-boss.
-- job_matches.matched_title: the role a match belongs to is worked out from the title embeddings when a role is removed.
-- job_matches.profile_hash: only ever read to decide whether to save the match again.
alter table profiles drop column last_scoring_ok;
alter table job_matches drop column matched_title, drop column profile_hash;
