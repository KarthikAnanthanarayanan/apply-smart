-- Recruitee, Personio, Pinpoint, Breezy and TikTok's careers site are no longer read: their companies go, with every job
-- they held and, through their foreign keys, those jobs' matches and title links.
delete from companies where job_board in ('recruitee', 'personio', 'pinpoint', 'breezy', 'tiktok');

alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr', 'smartrecruiters',
                       'rippling', 'jobadder', 'pageup', 'oracle', 'prosple'));
