-- A GitHub job list gets a companies row of its own (job_board 'github_list'): it holds the list's roles whose ads are
-- on employers' own sites, and the roles kept as the list gives them, and the nightly sync runs it like any board.
-- Three more boards are read: TikTok's careers site ('tiktok'), PageUp career sites ('pageup') and Oracle Recruiting
-- Cloud career sites ('oracle').
alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr', 'recruitee',
                       'breezy', 'pinpoint', 'personio', 'smartrecruiters', 'rippling', 'jobadder', 'tiktok', 'pageup', 'oracle', 'github_list'));
