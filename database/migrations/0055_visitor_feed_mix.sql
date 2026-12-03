-- The visitor feed leaves out recruitment agencies and job aggregators (flagged nightly by the cleanse step), and its
-- unfiltered first rows are recent entry-level roles, one per employer and per title, before the newest of the rest.

alter table companies add column intermediary boolean not null default false;

drop function feed_jobs(int, timestamptz, uuid, text[]);
drop function feed_count(text[]);

create function feed_jobs(
  p_limit             int,
  p_after_rank        smallint default null,
  p_after_updated     timestamptz default null,
  p_after_id          uuid default null,
  p_words             text[] default null
)
returns table (
  job_id       uuid,
  title        text,
  company      text,
  city         text,
  state        text,
  remote       boolean,
  apply_url    text,
  last_updated timestamptz,
  feed_rank    smallint
)
language sql
stable
set search_path = public
as $$
  with opening as (
    select o.id, o.last_updated
    from (
      select j.id, j.last_updated,
             row_number() over (partition by j.company_id order by j.last_updated desc, j.id desc) as by_company,
             row_number() over (partition by j.normalised_title order by j.last_updated desc, j.id desc) as by_title
      from jobs j
      join companies c on c.id = j.company_id
      where p_words is null
        and not c.intermediary
        and j.last_updated > now() - interval '14 days'
        and j.title ~* '\m(graduate|grad|intern|interns|internship|junior|jnr|entry[- ]level|trainee|traineeship|apprentice|apprenticeship|cadet|cadetship|vacationer|undergraduate)\M'
        and j.title !~* '\m(senior|snr|lead|principal|manager|head|director|chief|supervisor|experienced)\M'
    ) o
    where o.by_company = 1 and o.by_title = 1
    order by o.last_updated desc, o.id desc
    limit 40
  )
  select * from (
    select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated, 0::smallint
    from opening o
    join jobs j on j.id = o.id
    where p_after_id is null or (p_after_rank = 0 and (j.last_updated, j.id) < (p_after_updated, p_after_id))
    union all
    select j.id, j.title, j.company_name, j.city, j.state, j.remote, j.apply_url, j.last_updated, 1::smallint
    from jobs j
    join companies c on c.id = j.company_id
    where not c.intermediary
      and j.id not in (select id from opening)
      and (p_after_id is null or p_after_rank = 0 or (j.last_updated, j.id) < (p_after_updated, p_after_id))
      and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  ) feed (job_id, title, company, city, state, remote, apply_url, last_updated, feed_rank)
  order by feed.feed_rank, feed.last_updated desc, feed.job_id desc
  limit p_limit;
$$;

create function feed_count(p_words text[] default null)
returns bigint
language sql
stable
set search_path = public
as $$
  select count(*) from jobs j
  join companies c on c.id = j.company_id
  where not c.intermediary
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words));
$$;

revoke execute on function feed_jobs(int, smallint, timestamptz, uuid, text[]) from public, anon, authenticated;
revoke execute on function feed_count(text[]) from public, anon, authenticated;
grant execute on function feed_jobs(int, smallint, timestamptz, uuid, text[]) to service_role;
grant execute on function feed_count(text[]) to service_role;
