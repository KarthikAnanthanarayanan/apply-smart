-- A resume's file is deleted as soon as its parse ends (server/src/resumes/parseResume.ts: saved, failed for good,
-- replaced by a newer upload or deleted), so the nightly cleanse no longer sweeps the bucket for files left behind.
drop function unneeded_resume_files();
