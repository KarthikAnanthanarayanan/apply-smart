-- The companies whose jobs are listed, each with the web hosts its newest ads link to (where its own site is usually
-- among them) and its logo as it stands, for the monthly logo refresh (server/src/jobs/logos/refreshLogos.ts).
create function logo_companies()
returns table (
  company_id       uuid,
  name             text,
  company_board_id text,
  hosts            text[],
  logo_path        text,
  logo_fetched_at  timestamptz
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
         l.path, l.fetched_at
  from companies c
  left join logos l on l.company_id = c.id
  where not c.intermediary
    and exists (select 1 from jobs j where j.company_id = c.id)
  order by c.id;
$$;
revoke execute on function logo_companies() from public, anon, authenticated;
grant execute on function logo_companies() to service_role;
