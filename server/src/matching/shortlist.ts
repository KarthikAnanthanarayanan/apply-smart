import type { MatchFormula } from "./matchFormula.js";

// The user's shortlist and each job's fits, worked out in one statement against the database (matchFormula.ts has the
// formula): no vector leaves it, and best, cutoff, low, mid and high are worked out once a run. Every open job is read
// once, its title compared with each of the user's roles and its ad with their profile: there's no vector index, and
// best and the percentiles need every job anyway. Sent as SQL from here rather than kept as a database function.

// Fewer of the user's jobs with ads than this, and the percentiles are taken across every user's profile instead.
export const MIN_OWN_ADS = 30;
// A role whose best title is within this of its cutoff gives every job at its cutoff a titleFit of 1.
export const NARROW_SPREAD = 0.01;
// Percentiles closer together than this, and every job's resumeFit is 0.5.
export const FLAT_SPREAD = 0.005;

export interface ShortlistArgs {
  userId: string;
  roles: string[]; // normalised, as custom_titles keys them
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: graded as if no job had an ad
  formula: Pick<MatchFormula, "margin" | "floor" | "resumePct" | "topN">;
}

export interface RoleStats {
  title: string;
  best: number | null; // null when the role has no embedding
  cutoff: number | null;
}

export interface ShortlistStats {
  roles: RoleStats[];
  ads: number; // open jobs with an ad, among them the user's resume route's jobs
  pooled: boolean; // fewer than MIN_OWN_ADS: low, mid and high are every user's
  low: number | null; // 10th percentile of resume similarity
  mid: number | null; // median
  high: number | null; // 99th percentile
  resumePlaces: number; // jobs the resume route takes
}

export interface ShortlistedJob {
  job_id: string;
  title_fit: number;
  resume_fit: number;
  matched_title: string | null; // the role giving its titleFit, else the role nearest its title
  by_title: boolean;
  by_resume: boolean;
  facts: unknown;
}

export interface Shortlist {
  stats: ShortlistStats;
  jobs: ShortlistedJob[]; // and the jobs the user applied to that neither route found, graded the same way
}

export interface Queryable {
  query: <R extends object>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
}

const FIRST_ROLE = 7; // $1 user, $2 margin, $3 floor, $4 resume percent, $5 top N, $6 use the profile

export function shortlistSql(roleCount: number): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const any = (make: (i: number) => string, none: string, join: string) => (roleCount === 0 ? none : each(make, join));
  return `
with params as (
  select $1::uuid as user_id, $2::float8 as margin, $3::float8 as floor, $4::float8 as resume_pct, $5::int as top_n,
         $6::boolean as use_profile
),
sims as materialized (
  select j.id,
         ${each((i) => `1 - (j.title_embedding <=> (select c.embedding from custom_titles c where c.title = $${FIRST_ROLE + i})) as t${i}`)}${roleCount > 0 ? "," : ""}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p, params where p.id = params.user_id and params.use_profile)) as resume
  from jobs j
  where j.title_embedding is not null
),
own as (
  select count(s.resume)::int as ads,
         percentile_cont(array[0.1, 0.5, 0.99]) within group (order by s.resume) as spread${roleCount > 0 ? "," : ""}
         ${each((i) => `max(s.t${i}) as best${i}`)}
  from sims s
),
stats as (
  select o.ads,
         o.ads < ${MIN_OWN_ADS} as pooled,
         case when o.ads >= ${MIN_OWN_ADS} then o.spread
              else (select percentile_cont(array[0.1, 0.5, 0.99]) within group (order by 1 - (j.content_embedding <=> p.profile_embedding))
                    from jobs j cross join profiles p
                    where j.title_embedding is not null and j.content_embedding is not null and p.profile_embedding is not null)
         end as spread,
         least(ceil(params.resume_pct / 100 * o.ads), params.top_n)::int as resume_places${roleCount > 0 ? "," : ""}
         ${each((i) => `o.best${i}, case when o.best${i} is not null then greatest(o.best${i} - params.margin, params.floor) end as cutoff${i}`)}
  from own o, params
),
resume_top as (
  select s.id from sims s where s.resume is not null order by s.resume desc, s.id limit (select resume_places from stats)
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
fits as (
  select s.*,
         (${any((i) => `s.t${i} >= st.cutoff${i}`, "false", " or ")}) is true as by_title,
         s.id in (select id from resume_top) as by_resume${roleCount > 0 ? "," : ""}
         ${each(
           (i) =>
             `case when s.t${i} >= st.cutoff${i} then
                case when st.best${i} - st.cutoff${i} < ${NARROW_SPREAD} then 1.0
                     else least(1.0, greatest(0.0, (s.t${i} - st.cutoff${i}) / (st.best${i} - st.cutoff${i}))) end
              else 0.0 end as fit${i}`,
         )}
  from sims s cross join stats st
  where (${any((i) => `s.t${i} >= st.cutoff${i}`, "false", " or ")}) is true
     or s.id in (select id from resume_top)
     or s.id in (select id from applied)
),
graded as (
  select f.id, f.by_title, f.by_resume,
         coalesce(greatest(${any((i) => `f.fit${i}`, "0.0", ", ")}), 0.0) as title_fit,
         case when st.spread[1] is null or st.spread[3] - st.spread[1] < ${FLAT_SPREAD} then 0.5
              else least(1.0, greatest(0.0, (coalesce(f.resume, st.spread[2]) - st.spread[1]) / (st.spread[3] - st.spread[1]))) end
           as resume_fit,
         ${
           roleCount === 0
             ? "null::text"
             : `(select r.title from (values ${each((i) => `(f.fit${i}, f.t${i}, $${FIRST_ROLE + i}::text)`, ", ")}) as r(fit, sim, title)
             order by r.fit desc nulls last, r.sim desc nulls last, r.title limit 1)`
         } as matched_title
  from fits f
  cross join stats st
)
select json_build_object(
         'ads', st.ads,
         'pooled', st.pooled,
         'low', st.spread[1],
         'mid', st.spread[2],
         'high', st.spread[3],
         'resumePlaces', st.resume_places,
         'best', json_build_array(${any((i) => `st.best${i}`, "", ", ")}),
         'cutoff', json_build_array(${any((i) => `st.cutoff${i}`, "", ", ")})
       ) as stats,
       coalesce((
         select json_agg(json_build_object(
                  'job_id', g.id, 'title_fit', g.title_fit, 'resume_fit', g.resume_fit, 'matched_title', g.matched_title,
                  'by_title', g.by_title, 'by_resume', g.by_resume, 'facts', (select j.raw_data->'facts' from jobs j where j.id = g.id))
                order by g.id)
         from graded g
       ), '[]'::json) as jobs
from stats st`;
}

// The user's shortlist with each job's fits, and what they were worked out from.
export async function loadShortlist(db: Queryable, { userId, roles, useProfile, formula }: ShortlistArgs): Promise<Shortlist> {
  const { rows } = await db.query<{
    stats: Omit<ShortlistStats, "roles"> & { best: (number | null)[]; cutoff: (number | null)[] };
    jobs: ShortlistedJob[];
  }>(shortlistSql(roles.length), [userId, formula.margin, formula.floor, formula.resumePct, formula.topN, useProfile, ...roles]);
  const { best, cutoff, ...stats } = rows[0]!.stats;
  return {
    stats: { ...stats, roles: roles.map((title, i) => ({ title, best: best[i] ?? null, cutoff: cutoff[i] ?? null })) },
    jobs: rows[0]!.jobs,
  };
}
