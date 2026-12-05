-- Profiles and jobs have three levels: entry (which covers students, interns, graduates and juniors), mid and senior
-- (which covers leads and executives). A senior job whose title leads people says how: lead (a team) or exec (head of,
-- director, C-level). Education is saved in parts instead of one line the app split. A job
-- says whether it's for students (an internship) or new graduates (a graduate program), and a match names the user's
-- role it came from. A resume's file is deleted once it's parsed: only its parse and its file's name stay.

-- "Bachelor of Computer Science, UNSW (expected 2027)" in parts. The institution is what follows the last comma.
create function pg_temp.education_entry(p_line text) returns jsonb
language plpgsql immutable as $$
declare
  line text := btrim(p_line);
  year text := substring(line from '.*((?:19|20)[0-9]{2})');
  named text;
  comma int;
begin
  named := regexp_replace(line, '\s*\([^()]*\)\s*$', '');
  named := regexp_replace(named, '[,[:space:]–-]+((19|20)[0-9]{2})([[:space:]]*[–-][[:space:]]*((19|20)[0-9]{2}|present|current))?[[:space:]]*$', '', 'i');
  -- What the app's old split left behind: "UTS (expected (2029)" is "UTS".
  named := regexp_replace(named, '[[:space:]]*\(?[[:space:]]*(expected|anticipated)?[[:space:]]*$', '', 'i');
  comma := length(named) - strpos(reverse(named), ',') + 1;
  return jsonb_build_object(
    'qualification', btrim(case when strpos(named, ',') = 0 then named else left(named, comma - 1) end),
    'institution', case when strpos(named, ',') = 0 then null else nullif(btrim(substr(named, comma + 1)), '') end,
    'graduation_year', year::int,
    'completed', line !~* '(expected|in progress|current|present|underway|ongoing)'
  );
end $$;

create function pg_temp.education_list(p_list jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(case when jsonb_typeof(e) = 'string' then pg_temp.education_entry(e #>> '{}') else e end order by n), '[]')
  from jsonb_array_elements(p_list) with ordinality as t(e, n)
$$;

create function pg_temp.three_levels(p_level text) returns text
language sql immutable as $$
  select case p_level when 'junior' then 'entry' when 'lead' then 'senior' when 'executive' then 'senior' else p_level end
$$;

-- Profiles
alter table profiles drop constraint profiles_level_check;
update profiles set level = pg_temp.three_levels(level) where level in ('junior', 'lead', 'executive');
alter table profiles add constraint profiles_level_check check (level in ('entry', 'mid', 'senior'));
update profiles set education = pg_temp.education_list(education)
where education is not null and jsonb_path_exists(education, '$[*] ? (@.type() == "string")');

-- Resumes: the same for each parse, which is also kept with its file's name. file_path is null once the file is gone.
update resumes
set gemini_profile = gemini_profile
  || jsonb_build_object('level', pg_temp.three_levels(gemini_profile->>'level'))
  || jsonb_build_object('education', pg_temp.education_list(coalesce(gemini_profile->'education', '[]')))
where gemini_profile is not null;
alter table resumes add column file_name text check (length(file_name) <= 255);
alter table resumes alter column file_path drop not null;

-- At most p_limit resume parses a user a day (Sydney's day): takes one when there's one left. Identical files reuse
-- their parse and take none.
alter table profiles
  add column parse_day date,
  add column parses_on_day smallint not null default 0 check (parses_on_day >= 0);
create function claim_resume_parse(p_user_id uuid, p_limit int) returns boolean
language sql
volatile
set search_path = public
as $$
  update profiles
  set parses_on_day = case when parse_day = (now() at time zone 'Australia/Sydney')::date then parses_on_day + 1 else 1 end,
      parse_day = (now() at time zone 'Australia/Sydney')::date
  where id = p_user_id
    and (parse_day is distinct from (now() at time zone 'Australia/Sydney')::date or parses_on_day < p_limit)
  returning true;
$$;
revoke execute on function claim_resume_parse(uuid, int) from public, anon, authenticated;
grant execute on function claim_resume_parse(uuid, int) to service_role;

-- Jobs: facts.seniority becomes facts.level and facts.stage. A job whose title names no stage takes its job type's.
update jobs
set raw_data = jsonb_set(
  raw_data,
  '{facts}',
  ((raw_data->'facts') - 'seniority') || jsonb_strip_nulls(jsonb_build_object(
    'level', case
      when raw_data#>>'{facts,seniority}' in ('intern', 'graduate', 'entry') then 'entry'
      when raw_data#>>'{facts,seniority}' = 'mid' then 'mid'
      when raw_data#>>'{facts,seniority}' in ('senior', 'lead', 'exec') then 'senior'
      when employment_type in ('internship', 'graduate') then 'entry'
    end,
    'leads', case when raw_data#>>'{facts,seniority}' in ('lead', 'exec') then raw_data#>>'{facts,seniority}' end,
    'stage', case
      when raw_data#>>'{facts,seniority}' = 'intern' then 'internship'
      when raw_data#>>'{facts,seniority}' = 'graduate' then 'graduate'
      when employment_type = 'internship' then 'internship'
      when employment_type = 'graduate' then 'graduate'
    end
  ))
)
where raw_data ? 'facts' and (raw_data->'facts' ? 'seniority' or employment_type in ('internship', 'graduate'));

-- What scoring reads of a job's facts, as columns: no stored ad is read while every open job is scored.
alter table jobs drop column seniority;
alter table jobs
  add column level text generated always as (raw_data->'facts'->>'level') stored,
  add column stage text generated always as (raw_data->'facts'->>'stage') stored,
  add column credentials text[] generated always as (text_array(raw_data->'facts'->'credentials')) stored,
  add column graduation jsonb generated always as (raw_data->'facts'->'graduation') stored,
  add column leads text generated always as (raw_data->'facts'->>'leads') stored;

-- Matches: the user's role a match came from, as they wrote it. Scoring rescans every job for the user, so the
-- per-title clean-up for a removed role goes.
alter table job_matches add column matched_title text check (length(matched_title) <= 100);
drop function remove_title_matches(uuid, text[], text[], real);

-- A match lists the role it came from instead of the job's facts: nothing shows unmet requirements.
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
  apply_url       text,
  last_updated    timestamptz,
  match_score     smallint,
  matched_title   text,
  scored_at       timestamptz,
  applied_at      timestamptz,
  work_mode       text,
  employment_type text,
  posted_at       timestamptz,
  is_fresh        boolean
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, j.company_name, j.city, j.state, j.apply_url, j.last_updated,
         m.match_score, m.matched_title, m.scored_at, m.applied_at,
         j.work_mode, j.employment_type, j.posted_at, j.id in (select fresh_job_ids())
  from job_matches m
  join jobs j on j.id = m.job_id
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

-- The match model's weights are the code's (matchFormula.ts: v4): the setting holds v3's, for the old levels.
delete from settings where key = 'match_formula';
