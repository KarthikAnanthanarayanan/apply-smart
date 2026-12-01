-- companies.job_board: add JobAdder.
alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr', 'recruitee', 'breezy', 'pinpoint', 'personio', 'smartrecruiters', 'rippling', 'jobadder'));
