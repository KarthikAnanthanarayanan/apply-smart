-- remote: the board says the job is remote. city keeps the real place (it used to be "Remote").
alter table jobs add column remote boolean not null default false;
update jobs set city = null, remote = true where city = 'Remote';
