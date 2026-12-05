-- What a job card shows besides its title and employer, all read by rules as a job is saved: its pay (raw_data.facts.pay,
-- pay.ts), how many other places it's in ("Sydney +3"), and its employer's logo. Both lists return them.

-- Other places in Australia the job is in, besides its city.
alter table jobs add column more_places smallint not null default 0 check (more_places >= 0);

-- One logo a company: a 96x96 WebP in the public logos bucket at logos/<company_id>.<hash>.webp, where source says what it
-- was made from (the company's own site icon) and width how wide that was. A company with no usable logo has no row.
create table logos (
  company_id uuid primary key references companies (id) on delete cascade,
  path       text not null check (length(path) <= 200),
  source     text not null check (length(source) <= 500),
  width      smallint not null check (width > 0),
  fetched_at timestamptz not null default now()
);
alter table logos enable row level security;
revoke all on logos from public, anon, authenticated;

-- The logos bucket: public, read straight from the browser; written by the backend only (service role).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', true, 65536, array['image/webp'])
on conflict (id) do nothing;

drop function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid);
create function feed_jobs(
  p_limit          int,
  p_after_posted   timestamptz default null,
  p_after_updated  timestamptz default null,
  p_after_id       uuid default null,
  p_words          text[] default null,
  p_exclude_user   uuid default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  more_places     smallint,
  apply_url       text,
  last_updated    timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean,
  pay             jsonb,
  logo            text
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', l.path
  from jobs j
  left join logos l on l.company_id = j.company_id
  where not exists (select 1 from companies c where c.id = j.company_id and c.intermediary)
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$$;
revoke execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid) from public, anon, authenticated;
grant execute on function feed_jobs(int, timestamptz, timestamptz, uuid, text[], uuid) to service_role;

drop function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]);
create function list_matches(
  p_user_id           uuid,
  p_limit             int,
  p_view              text default 'open',
  p_after_score       smallint default null,
  p_after_scored_at   timestamptz default null,
  p_after_applied_at  timestamptz default null,
  p_after_job_id      uuid default null,
  p_words             text[] default null
)
returns table (
  job_id          uuid,
  title           text,
  company         text,
  city            text,
  state           text,
  more_places     smallint,
  apply_url       text,
  last_updated    timestamptz,
  match_score     smallint,
  matched_title   text,
  scored_at       timestamptz,
  applied_at      timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean,
  pay             jsonb,
  logo            text
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         m.match_score, m.matched_title, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', l.path
  from job_matches m
  join jobs j on j.id = m.job_id
  left join logos l on l.company_id = j.company_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null
          when 'yours' then m.applied_at is null
          else false
        end
    and (p_view = 'applied' or p_after_job_id is null
         or (m.match_score, m.scored_at, m.job_id) < (p_after_score, p_after_scored_at, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ilike all (p_words))
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           case when p_view <> 'applied' then m.scored_at end desc,
           m.job_id desc
  limit p_limit;
$$;
revoke execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) from public, anon, authenticated;
grant execute on function list_matches(uuid, int, text, smallint, timestamptz, timestamptz, uuid, text[]) to service_role;
