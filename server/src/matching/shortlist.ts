import { MAX_SCORE, MIN_SCORE, type MatchFormula } from "./matchFormula.js";

// The user's shortlist and each job's fits, worked out in one statement against the database (matchFormula.ts has the
// formula): no vector leaves it, and each role's best and cutoff and the anchors of the user's resume fits are worked
// out once a run. Every open job is read once, its title compared with each of the user's roles and its ad with their
// profile: there's no vector index, and the bests and anchors need every job anyway. Sent as SQL from here rather than
// kept as a database function.

// Titles within this of the floor at best: every title at the floor or above has a titleFit of 1.
export const NARROW_SPREAD = 0.01;
// Resume anchors closer than this: every ad has a resumeFit of 0.5.
export const NARROW_RESUME = 0.005;

export interface ShortlistArgs {
  userId: string;
  roles: string[]; // normalised, as custom_titles keys them
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: graded as if no job had an ad
  formula: Pick<MatchFormula, "margin" | "floor" | "resumePct" | "topN" | "titleWeight" | "resumeWeight" | "minShortlist">;
  fillPool?: number; // fill candidates past the places to fill, for the scores to choose among (default FILL_POOL)
}

export const FILL_POOL = 250;

export interface RoleStats {
  title: string;
  best: number | null; // null when the role has no embedding
  cutoff: number | null;
}

export interface ShortlistStats {
  roles: RoleStats[];
  ads: number; // open jobs with an ad
  resumePlaces: number; // jobs the resume route takes
  resumeLow: number | null; // the 10th percentile of the user's resume similarities: a resumeFit of 0
  resumeHigh: number | null; // the mean of their top 10: a resumeFit of 1
  toFill: number; // places the minimum shortlist still needs after both routes
}

export interface ShortlistedJob {
  job_id: string;
  title_fit: number;
  resume_fit: number;
  matched_title: string | null; // the role nearest its title
  by_title: boolean;
  by_resume: boolean;
  facts: unknown;
}

// An open job neither route found, which may fill a place the minimum shortlist needs.
export interface FillCandidate extends ShortlistedJob {
  has_ad: boolean;
  base: number; // its score before the level adjustment and caps
}

export interface Shortlist {
  stats: ShortlistStats;
  jobs: ShortlistedJob[]; // both routes' jobs, and the jobs the user applied to that neither found
  // When toFill > 0: the best toFill + fillPool other open jobs not applied to, by base score, those with ads first.
  fill: FillCandidate[];
  fillLimit: number; // how many fill could hold: fewer means there are no more
}

export interface Queryable {
  query: <R extends object>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
}

// $1 user, $2 margin, $3 floor, $4 resume percent, $5 top N, $6 use the profile, $7 title weight, $8 resume weight,
// $9 minimum shortlist, $10 fill pool
const FIRST_ROLE = 11;

export function shortlistSql(roleCount: number): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const any = (make: (i: number) => string, none: string, join: string) => (roleCount === 0 ? none : each(make, join));
  const comma = roleCount > 0 ? "," : "";
  const job = (alias: string) =>
    `json_build_object('job_id', ${alias}.id, 'title_fit', ${alias}.title_fit, 'resume_fit', ${alias}.resume_fit,
       'matched_title', ${alias}.matched_title, 'by_title', ${alias}.by_title, 'by_resume', ${alias}.by_resume,
       'facts', (select j.raw_data->'facts' from jobs j where j.id = ${alias}.id)`;
  return `
with params as (
  select $1::uuid as user_id, $2::float8 as margin, $3::float8 as floor, $4::float8 as resume_pct, $5::int as top_n,
         $6::boolean as use_profile, $7::float8 as title_weight, $8::float8 as resume_weight, $9::int as min_shortlist,
         $10::int as fill_pool
),
sims as materialized (
  select j.id,
         ${each((i) => `1 - (j.title_embedding <=> (select c.embedding from custom_titles c where c.title = $${FIRST_ROLE + i})) as t${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p, params where p.id = params.user_id and params.use_profile)) as resume
  from jobs j
  where j.title_embedding is not null
),
own as (
  select count(s.resume)::int as ads,
         percentile_cont(0.1) within group (order by s.resume) as resume_low,
         (select avg(t.resume) from (select s2.resume from sims s2 where s2.resume is not null order by s2.resume desc limit 10) t) as resume_high${comma}
         ${each((i) => `max(s.t${i}) as best${i}`)}
  from sims s
),
stats as (
  select o.ads, o.resume_low, o.resume_high,
         least(ceil(params.resume_pct / 100 * o.ads), params.top_n)::int as resume_places,
         ${roleCount === 0 ? "null::float8" : `greatest(${each((i) => `o.best${i}`, ", ")})`} as best_any${comma}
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
         s.id in (select id from resume_top) as by_resume,
         s.id in (select id from applied) as applied${comma}
         ${each(
           (i) =>
             `case when st.best_any is null or s.t${i} is null then 0.0
                   when st.best_any - params.floor < ${NARROW_SPREAD} then case when s.t${i} >= params.floor then 1.0 else 0.0 end
                   else least(1.0, greatest(0.0, (s.t${i} - params.floor) / (st.best_any - params.floor))) end as fit${i}`,
         )}
  from sims s cross join stats st cross join params
),
titled as (
  select f.*,
         coalesce(greatest(${any((i) => `f.fit${i}`, "0.0", ", ")}), 0.0) as title_fit,
         ${
           roleCount === 0
             ? "null::text"
             : `(select r.title from (values ${each((i) => `(f.fit${i}, f.t${i}, $${FIRST_ROLE + i}::text)`, ", ")}) as r(fit, sim, title)
             order by r.fit desc, r.sim desc nulls last, r.title limit 1)`
         } as matched_title
  from fits f
),
graded as (
  select t.id, t.by_title, t.by_resume, t.applied, t.title_fit, t.matched_title, t.resume is not null as has_ad,
         case when t.resume is null then 0.4 + 0.2 * t.title_fit
              when not (st.resume_high - st.resume_low >= ${NARROW_RESUME}) then 0.5
              else least(1.0, greatest(0.0, (t.resume - st.resume_low) / (st.resume_high - st.resume_low))) end as resume_fit
  from titled t cross join stats st
),
listed as (
  select g.* from graded g where g.by_title or g.by_resume or g.applied
),
need as (
  select greatest(0, params.min_shortlist - (select count(*) from listed l where not l.applied))::int as to_fill from params
),
fill as (
  select g.*, ${MIN_SCORE} + ${MAX_SCORE - MIN_SCORE} * (params.title_weight * g.title_fit + params.resume_weight * g.resume_fit) as base
  from graded g cross join params
  where not (g.by_title or g.by_resume or g.applied) and (select to_fill from need) > 0
  order by g.has_ad desc, base desc, g.id desc
  limit (select to_fill from need) + (select fill_pool from params)
)
select json_build_object(
         'ads', st.ads,
         'resumePlaces', st.resume_places,
         'resumeLow', st.resume_low,
         'resumeHigh', st.resume_high,
         'toFill', (select to_fill from need),
         'fillLimit', (select to_fill from need) + (select fill_pool from params),
         'best', json_build_array(${any((i) => `st.best${i}`, "", ", ")}),
         'cutoff', json_build_array(${any((i) => `st.cutoff${i}`, "", ", ")})
       ) as stats,
       coalesce((select json_agg(${job("l")}) order by l.id) from listed l), '[]'::json) as jobs,
       coalesce((select json_agg(${job("f")}, 'has_ad', f.has_ad, 'base', f.base) order by f.has_ad desc, f.base desc, f.id desc) from fill f), '[]'::json) as fill
from stats st`;
}

// The user's shortlist with each job's fits, what they were worked out from, and the candidates for any places the
// minimum shortlist still needs.
export async function loadShortlist(
  db: Queryable,
  { userId, roles, useProfile, formula, fillPool = FILL_POOL }: ShortlistArgs,
): Promise<Shortlist> {
  const { rows } = await db.query<{
    stats: Omit<ShortlistStats, "roles"> & { best: (number | null)[]; cutoff: (number | null)[]; fillLimit: number };
    jobs: ShortlistedJob[];
    fill: FillCandidate[];
  }>(shortlistSql(roles.length), [
    userId,
    formula.margin,
    formula.floor,
    formula.resumePct,
    formula.topN,
    useProfile,
    formula.titleWeight,
    formula.resumeWeight,
    formula.minShortlist,
    fillPool,
    ...roles,
  ]);
  const { best, cutoff, fillLimit, ...stats } = rows[0]!.stats;
  return {
    stats: { ...stats, roles: roles.map((title, i) => ({ title, best: best[i] ?? null, cutoff: cutoff[i] ?? null })) },
    jobs: rows[0]!.jobs,
    fill: rows[0]!.fill,
    fillLimit,
  };
}
