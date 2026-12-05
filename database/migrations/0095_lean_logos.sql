-- A logo row is its company and its file's path, which names the file's content (so browsers cache it). The source it
-- came from, its width and when it was fetched were never shown: the monthly refresh fetches every company's logo again,
-- and an icon's size and shape are checked as it's made (server/src/jobs/logos/logoImage.ts), not stored.
drop function logo_companies();
alter table logos
  drop column source,
  drop column width,
  drop column fetched_at;

-- The companies whose jobs are listed, each with the web hosts its newest ads link to (where its own site is usually
-- among them) and its logo's path, for the monthly logo refresh (server/src/jobs/logos/refreshLogos.ts).
create function logo_companies()
returns table (
  company_id       uuid,
  name             text,
  company_board_id text,
  hosts            text[],
  logo_path        text
)
language sql
stable
set search_path = public
as $$
  select c.id, c.name, c.company_board_id,
         coalesce((
           select array_agg(distinct lower(m[1]))
           from (select j.raw_data, j.apply_url from jobs j
                 where j.company_id = c.id order by j.last_updated desc limit 20) j
           cross join lateral regexp_matches(j.raw_data::text || ' ' || coalesce(j.apply_url, ''),
                                             '(?:https?://|www\.)([a-z0-9.-]+\.[a-z]{2,})', 'gi') m
         ), '{}'),
         l.path
  from companies c
  left join logos l on l.company_id = c.id
  where not c.intermediary
    and exists (select 1 from jobs j where j.company_id = c.id)
  order by c.id;
$$;
revoke execute on function logo_companies() from public, anon, authenticated;
grant execute on function logo_companies() to service_role;
