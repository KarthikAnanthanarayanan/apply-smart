-- The feed's order (feed_jobs: newest posted first, then last updated, then id) as an index, so a page reads its rows
-- from the top of the index instead of reading and sorting every job: the visitor feed's first page took 330ms locally
-- (16k jobs), 2ms with it.
create index jobs_feed_order_idx on jobs ((coalesce(posted_at, '-infinity'::timestamptz)) desc, last_updated desc, id desc);

-- More roles' count, without reading every job's row: the listed jobs, less the agencies' jobs and the user's matched
-- ones (each found by index). 27ms locally, 5ms this way.
create or replace function match_view_counts(p_user_id uuid)
returns table (yours bigint, more bigint, applied bigint)
language sql
stable
set search_path = public
as $$
  select (select count(*) from job_matches where user_id = p_user_id and applied_at is null),
         (select count(*) from jobs)
           - (select count(*) from jobs j join companies c on c.id = j.company_id where c.intermediary)
           - (select count(*)
              from job_matches m
              where m.user_id = p_user_id
                and not exists (select 1 from jobs j join companies c on c.id = j.company_id
                                where j.id = m.job_id and c.intermediary)),
         (select count(*) from job_matches where user_id = p_user_id and applied_at is not null);
$$;
