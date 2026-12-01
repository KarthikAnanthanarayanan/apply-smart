delete from settings where key = 'last_health_report';
drop function count_linked_jobs();
alter table jobs drop column created_at;
