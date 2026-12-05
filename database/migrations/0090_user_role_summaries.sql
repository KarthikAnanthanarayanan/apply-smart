-- Each user's wanted roles live in user_role_summaries alone: the role as the user entered it (role_title, which the
-- role chips and an intern match's title show), its place in their list (position, so the chips keep the user's
-- order), and its summary (signals.ts: the role with the user's grade and credentials), which references
-- role_summaries, where each summary's embedding is kept once for every user with it. Confirming a profile works out
-- the summaries and embeds any role_summaries doesn't have yet, so a scoring run reads them and calls no AI.
--
-- summary is null while a role's summary isn't worked out: for the roles copied below from profiles.wanted_roles (the
-- summary is made in code from the user's resume as well as the role, so SQL can't make it; the worker works them out
-- when it starts, and any confirm does), and for a role whose summary couldn't be embedded when the user confirmed
-- (the next confirm tries again). Scoring gives such a role no summary similarity, as it did when its embedding failed.
create table user_role_summaries (
  user_id uuid not null references profiles (id) on delete cascade,
  role_title text not null,
  position smallint not null check (position between 0 and 9),
  summary text references role_summaries (summary),
  primary key (user_id, role_title)
);
alter table user_role_summaries enable row level security; -- backend only: no browser access
revoke all on user_role_summaries from anon, authenticated;
grant select, insert, update, delete on user_role_summaries to service_role;

insert into user_role_summaries (user_id, role_title, position)
select p.id, r.title, (r.n - 1)::smallint
from profiles p cross join lateral unnest(p.wanted_roles) with ordinality as r (title, n)
where trim(r.title) <> ''
on conflict (user_id, role_title) do nothing;

alter table profiles drop column wanted_roles;
