-- profiles.level: the seniority the user confirmed, used when scoring jobs.
alter table profiles add column level text
  check (level in ('entry', 'junior', 'mid', 'senior', 'lead', 'executive'));

-- job_matches: gemini_reasons holds what lines up, gemini_checks what the user should check before applying.
alter table job_matches add column gemini_checks text[] not null default '{}';
alter table job_matches add column scored_at timestamptz not null default now();

-- resumes bucket: private, written by the backend only (service role).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'resumes',
  'resumes',
  false,
  10485760,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
on conflict (id) do nothing;

-- match_candidates: the user's next jobs to score. Jobs linked to one of the standard titles, in the user's state
-- or remote, that the user has no match row for yet, newest first.
create function match_candidates(
  p_user_id           uuid,
  p_standard_title_ids uuid[],
  p_state             text,
  p_limit             int
)
returns table (
  id           uuid,
  title        text,
  company_name text,
  city         text,
  state        text,
  remote       boolean,
  raw_data     jsonb
)
language sql
stable
set search_path = public
as $$
  select j.id, j.title, c.name, j.city, j.state, j.remote, j.raw_data
  from jobs j
  join companies c on c.id = j.company_id
  where exists (
      select 1 from job_standard_titles jst
      where jst.job_id = j.id and jst.standard_title_id = any (p_standard_title_ids)
    )
    and (j.remote or j.state = p_state)
    and not exists (
      select 1 from job_matches m where m.user_id = p_user_id and m.job_id = j.id
    )
  order by j.last_updated desc
  limit p_limit;
$$;

-- Backend only: it takes any user's id.
revoke execute on function match_candidates(uuid, uuid[], text, int) from public, anon, authenticated;
grant execute on function match_candidates(uuid, uuid[], text, int) to service_role;
