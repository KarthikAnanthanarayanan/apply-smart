-- Prosple's API is read for Australia's graduate jobs and internships (job_board 'prosple'), and the GitHub job list is
-- no longer read: its companies row goes, with every job it held (the roles kept as the list gave them, and the
-- employers' ads held as the list's) and, through their foreign keys, those jobs' matches and title links. Jobs on
-- employers' own boards stay, the boards the list's runs added included.
delete from companies where job_board = 'github_list';

alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr', 'recruitee',
                       'breezy', 'pinpoint', 'personio', 'smartrecruiters', 'rippling', 'jobadder', 'tiktok', 'pageup', 'oracle', 'prosple'));

-- Prosple Australia (site 6). Until PROSPLE_CLIENT_ID and PROSPLE_CLIENT_SECRET are set, the nightly sync skips it.
insert into companies (name, job_board, company_board_id)
values ('Prosple', 'prosple', '6')
on conflict (job_board, company_board_id) do nothing;
