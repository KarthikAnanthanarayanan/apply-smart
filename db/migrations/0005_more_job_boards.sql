-- companies.job_board: add Workday, Workable, Teamtailor and BambooHR.
-- Workday's company_board_id is "{host}.{data centre}/{site}", e.g. "nvidia.wd5/NVIDIAExternalCareerSite".
alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr'));
