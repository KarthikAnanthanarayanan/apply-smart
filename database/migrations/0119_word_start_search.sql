-- The keyword filter matches each word at the start of a word in the title or company name, not anywhere inside one:
-- "art" no longer finds "Partner" or "Smart". p_words are now regular expressions, '(^|\W)art' (built by
-- readJobFilters), instead of ilike's '%art%'. Each function is otherwise as before; replacing them keeps their grants.

CREATE OR REPLACE FUNCTION public.feed_count(p_words text[] DEFAULT NULL::text[], p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select count(*) from jobs j
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types);
$function$
;

CREATE OR REPLACE FUNCTION public.feed_jobs(p_limit integer, p_after_posted timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_updated timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_exclude_user uuid DEFAULT NULL::uuid, p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text, last_updated timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay jsonb, logo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids()),
         j.raw_data->'facts'->'pay', c.logo_path
  from jobs j
  join companies c on c.id = j.company_id
  where (p_words is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all (p_words))
    and job_passes(j.state, j.work_mode, j.employment_type, p_states, p_modes, p_types)
    and (p_exclude_user is null
         or not exists (select 1 from job_matches m where m.user_id = p_exclude_user and m.job_id = j.id
                          and (m.match_score is not null or m.applied_at is not null)))
    and (p_after_id is null
         or (coalesce(j.posted_at, '-infinity'), j.last_updated, j.id)
            < (coalesce(p_after_posted, '-infinity'), p_after_updated, p_after_id))
  order by coalesce(j.posted_at, '-infinity') desc, j.last_updated desc, j.id desc
  limit p_limit;
$function$
;

CREATE OR REPLACE FUNCTION public.list_matches(p_user_id uuid, p_limit integer, p_view text DEFAULT 'open'::text, p_after_score smallint DEFAULT NULL::smallint, p_after_applied_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job_id uuid DEFAULT NULL::uuid, p_words text[] DEFAULT NULL::text[], p_states text[] DEFAULT NULL::text[], p_modes text[] DEFAULT NULL::text[], p_types text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, title text, company text, city text, state text, more_places smallint, apply_url text, last_updated timestamp with time zone, match_score smallint, applied_at timestamp with time zone, work_mode text, employment_type text, posted_at timestamp with time zone, is_fresh boolean, pay jsonb, logo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select j.id, j.title, j.company_name, j.city, j.state, j.more_places, j.apply_url, j.last_updated,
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
$function$;
