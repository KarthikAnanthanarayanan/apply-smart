-- The education, experience and projects the user confirmed and can edit on their profile, in the shapes the resume
-- parse gives them (resumes.gemini_profile): education a list of "Qualification, Institution (year)" texts, experience
-- a list of {title, company, start, end, highlights}, projects a list of {name, description, tools}. Confirming seeds
-- them from the parse, and scoring reads them from here. Null until the profile is confirmed with them.

alter table profiles
  add column education jsonb check (jsonb_typeof(education) = 'array'),
  add column experience jsonb check (jsonb_typeof(experience) = 'array'),
  add column projects jsonb check (jsonb_typeof(projects) = 'array');

-- Profiles confirmed before these columns existed take them from their newest parsed resume, as a confirm now would.
update profiles p
set education = case when jsonb_typeof(r.gemini_profile -> 'education') = 'array' then r.gemini_profile -> 'education' else '[]' end,
    experience = case when jsonb_typeof(r.gemini_profile -> 'experience') = 'array' then r.gemini_profile -> 'experience' else '[]' end,
    projects = case when jsonb_typeof(r.gemini_profile -> 'projects') = 'array' then r.gemini_profile -> 'projects' else '[]' end
from (
  select distinct on (user_id) user_id, gemini_profile
  from resumes
  where parse_status = 'ready' and jsonb_typeof(gemini_profile) = 'object'
  order by user_id, uploaded_at desc, id desc
) r
where r.user_id = p.id
  and p.education is null
  and p.wanted_roles <> '{}';
