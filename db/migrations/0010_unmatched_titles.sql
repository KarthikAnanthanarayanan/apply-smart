-- unmatched_titles: titles Gemini found no standard title for. The nightly tagger skips them until a week after
-- last_tried, instead of sending them again every night.
create table unmatched_titles (
  title      text primary key check (title = lower(trim(title))),
  last_tried timestamptz not null default now()
);

-- Backend only, like title_synonyms: RLS on with no policies, and no grant to authenticated.
alter table unmatched_titles enable row level security;
grant select, insert, update, delete on unmatched_titles to service_role;
