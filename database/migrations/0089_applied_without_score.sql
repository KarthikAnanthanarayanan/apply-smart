-- Any open job can be saved to Applied. A More roles job the user applies to gets a match with no score until the next
-- scoring run scores it, and moving it back deletes that match; so a match without a score is always an applied one.
alter table job_matches alter column match_score drop not null;
alter table job_matches add constraint job_matches_scored_or_applied check (match_score is not null or applied_at is not null);
