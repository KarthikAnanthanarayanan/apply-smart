-- The nightly tag-job-titles step became embed-job-titles (0063), so its pg-boss queue and the jobs it kept go.
do $$
begin
  if to_regclass('pgboss.queue') is not null then
    perform pgboss.delete_queue(name) from pgboss.queue where name = 'tag-job-titles';
  end if;
end
$$;
