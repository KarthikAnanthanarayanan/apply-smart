-- Jobs keep only what a card shows or the sync, feed and matching use. more_places (a card's "+3") is gone.
-- last_updated is folded into posted_at: a job whose board gives no posted date is dated when the board last updated
-- it, or when it was first stored, and the feed is ordered by posted_at alone. level, stage, leads and clean_title were
-- generated copies of raw_data, which matching now reads directly. raw_data loses the keys nothing reads: title_words
-- and title_field, and facts' graduation and seniority. Rewriting rows here isn't a real change, so changed_at stays.

drop function match_cards(uuid, uuid[]);
drop function feed_jobs(integer, timestamptz, timestamptz, uuid, text[], uuid, text[], text[], text[]);
drop function list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]);

alter table jobs disable trigger jobs_changed_at;
update jobs set posted_at = last_updated where posted_at is null;
update jobs set raw_data = raw_data - 'title_words' - 'title_field' where raw_data ?| array['title_words', 'title_field'];
update jobs set raw_data = jsonb_set(raw_data, '{facts}', (raw_data->'facts') - 'graduation' - 'seniority')
  where raw_data->'facts' ?| array['graduation', 'seniority'];
alter table jobs enable trigger jobs_changed_at;

drop index jobs_feed_order_idx;
drop index jobs_posted_at_idx;
alter table jobs
  drop column last_updated,
  drop column more_places,
  drop column level,
  drop column stage,
  drop column leads,
  drop column clean_title,
  alter column posted_at set default now(),
  alter column posted_at set not null;
create index jobs_feed_order_idx on jobs (posted_at desc, id desc);

-- With no generated columns left, a row is unchanged when it equals the old one.
CREATE OR REPLACE FUNCTION public.jobs_set_changed_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if tg_op = 'UPDATE' and to_jsonb(new) = to_jsonb(old) then return new; end if;
  new.changed_at := now();
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.fresh_job_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select id from jobs order by posted_at desc, id desc limit 20;
$function$
;

CREATE FUNCTION public.feed_jobs(p_limit integer, p_after_posted timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_exclude_user uuid DEFAULT NULL::uuid, p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay jsonb, logo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from jobs j
  join companies c on c.id = j.company_id
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id
                          and (m.match_score is not null or m.applied_at is not null)))
    and (p_after_id is null or (j.posted_at, j.id) < (p_after_posted, p_after_id))
  order by j.posted_at desc, j.id desc
  limit p_limit;
$function$
;

CREATE FUNCTION public.match_cards(p_user_id uuid, p_job_ids uuid[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, match_score smallint, applied_at timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay jsonb, logo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         m.match_score, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from job_matches m
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id and m.job_id = any (p_job_ids)
    and (m.match_score is not null or m.applied_at is not null)
  order by m.match_score desc nulls last, m.job_id desc;
$function$
;

CREATE FUNCTION public.list_matches(p_user_id uuid, p_limit integer, p_view text DEFAULT 'open'::text, p_after_score smallint DEFAULT NULL::smallint, p_after_applied_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, apply_url text, match_score smallint, applied_at timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay jsonb, logo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url,
         m.match_score, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from job_matches m
  join jobs j on j.id = m.job_id
  join companies c on c.id = j.company_id
  where m.user_id = p_user_id
    and case p_view
          when 'applied' then m.applied_at is not null
            and (p_after_job_id is null or (m.applied_at, m.job_id) < (p_after_applied_at, p_after_job_id))
          when 'open' then m.applied_at is null and m.match_score is not null
          when 'yours' then m.applied_at is null and m.match_score is not null
          else false
        end
    and (p_view = 'applied' or p_after_job_id is null or (m.match_score, m.job_id) < (p_after_score, p_after_job_id))
    and (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
  order by case when p_view = 'applied' then m.applied_at end desc,
           case when p_view <> 'applied' then m.match_score end desc,
           m.job_id desc
  limit p_limit;
$function$
;

revoke all on function feed_jobs(integer, timestamptz, uuid, text[], uuid, text[], text[], text[]) from public;
revoke all on function match_cards(uuid, uuid[]) from public;
revoke all on function list_matches(uuid, integer, text, smallint, timestamptz, uuid, text[], text[], text[], text[]) from public;
