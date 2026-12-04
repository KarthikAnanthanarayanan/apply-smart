import { SENIORITY_LEVELS } from "./factChecks.js";
import { FEATURES, type MatchFormula } from "./matchFormula.js";

// Every open job's features and chance of being a good match for one user (matchFormula.ts has the model), worked out
// in one statement against the database, and the jobs that make their Yours list. No vector leaves it. Every open job
// is read once, its title compared with each of the user's roles and its ad with their profile: there's no vector
// index, and the user's best title and the mean and spread of their ads need every job anyway. Sent as SQL from here
// rather than kept as a database function.

export interface ShortlistArgs {
  userId: string;
  roles: string[]; // normalised, as custom_titles keys them
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every fitZ is 0
  levelAt: number; // the user's level as an index of LEVELS
  formula: Pick<MatchFormula, "intercept" | "weights" | "minYours">;
}

export interface RoleStats {
  title: string;
  best: number | null; // its best job title's similarity; null when the role has no embedding
}

export interface ShortlistStats {
  roles: RoleStats[];
  ads: number; // open jobs with an ad
  resumeMean: number | null; // the mean of the user's resume similarities over every ad: a fitZ of 0
  resumeSd: number | null; // their standard deviation: a fitZ of 1 above the mean
  likely: number; // open jobs not applied to with a p of 0.5 or more
}

export interface ScoredJob {
  job_id: string;
  p: number;
  role_match: number;
  role_match_gap: number;
  fit_z: number;
  has_ad: boolean;
  level_gap: number | null; // levels above the user's (-1 below it), null when the job states none
  facts: unknown;
}

export interface ShortlistedJob extends ScoredJob {
  in_yours: boolean; // false for a job the user applied to: graded, but taking no place in Yours
}

export interface Shortlist {
  stats: ShortlistStats;
  jobs: ShortlistedJob[]; // Yours, and the jobs the user applied to
}

export interface Queryable {
  query: <R extends object>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
}

// $1 user, $2 use the profile, $3 minimum Yours, $4 the user's level, $5 intercept, then the weights in FEATURES order
const FIRST_ROLE = 6 + FEATURES.length;
const LOGIT_LIMIT = 50; // past this p is 0 or 1 to float precision, and e^x can't overflow
// Jobs read first, as a multiple of minYours: enough that a level weighing them down rarely sets the bound, so few are
// read after (measured against the calibration profiles: 1 read up to 1,700 in all, 1.5 at most 560).
const FIRST_READ = 1.5;

const weight = (feature: (typeof FEATURES)[number]) => `params.w_${feature}`;

// A job's levels above the user's (-1 below it, null stating none), from its seniority: SENIORITY_LEVELS in SQL.
function levelGapSql(seniority: string): string {
  const ranges = Object.entries(SENIORITY_LEVELS).map(
    ([name, [low, high]]) =>
      `when '${name}' then case when params.level_at < ${low} then ${low} - params.level_at when params.level_at > ${high} then -1 else 0 end`,
  );
  return `(case ${seniority} ${ranges.join(" ")} end)`;
}

// What a job's level adds to its logit.
function levelTermSql(gap: string): string {
  const flag = (condition: string) => `coalesce((${condition})::int, 0)`;
  return (
    `${weight("levelBelow")} * ${flag(`${gap} < 0`)} + ${weight("levelFits")} * ${flag(`${gap} = 0`)}` +
    ` + ${weight("levelOneAbove")} * ${flag(`${gap} = 1`)} + ${weight("levelTwoAbove")} * ${flag(`${gap} >= 2`)}`
  );
}

const LEVEL_WEIGHTS = `0, ${weight("levelBelow")}, ${weight("levelFits")}, ${weight("levelOneAbove")}, ${weight("levelTwoAbove")}`;

// The statements' common part: params, applied, own (the user's bests and ads), then scored: open jobs with their
// features, facts and p. A job's level is in its facts, which means reading its stored ad, so with onlyContenders only
// the jobs that could make Yours or reach a p of 0.5 are read and scored, with those the user applied to. Without its
// level a job's logit is its partial; its level moves that by at most the largest level weight up (raise). The jobs
// not applied to with the best partials, FIRST_READ times minYours of them, are read first: the minYours-th best logit
// among them is no higher than the minYours-th best of all those not applied to, so a job whose partial plus the raise
// is below that and below 0 is surely neither in Yours nor at a p of 0.5.
function scoredCtes(roleCount: number, onlyContenders: boolean): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const comma = roleCount > 0 ? "," : "";
  const factsOf = (id: string) => `(select j.raw_data->'facts' from jobs j where j.id = ${id})`;
  const contenders = onlyContenders
    ? `first as materialized (
  select f.id, f.partial, ${factsOf("f.id")} as facts
  from featured f where f.id not in (select id from applied)
  order by f.partial desc limit (select ceil(${FIRST_READ} * greatest(min_yours, 1))::int from params)
),
bound as materialized (
  select least(0.0, coalesce(
           (select t.partial + ${levelTermSql(levelGapSql("(t.facts->>'seniority')"))} as logit from first t
            order by logit desc offset greatest(params.min_yours, 1) - 1 limit 1),
           '-infinity'::float8)) as below,
         greatest(${LEVEL_WEIGHTS}) as raise
  from params
),
facts as materialized (
  select f.id, coalesce(t.facts, ${factsOf("f.id")}) as facts
  from featured f cross join bound b left join first t on t.id = f.id
  where f.partial + b.raise >= b.below or f.id in (select id from applied)
),`
    : `facts as materialized (
  select f.id, ${factsOf("f.id")} as facts from featured f
),`;
  return `
with params as (
  select $1::uuid as user_id, $2::boolean as use_profile, $3::int as min_yours, $4::int as level_at, $5::float8 as intercept,
         ${FEATURES.map((feature, i) => `$${6 + i}::float8 as w_${feature}`).join(", ")}
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
sims as materialized (
  select j.id, j.content_embedding is not null as has_ad,
         ${each((i) => `1 - (j.title_embedding <=> (select c.embedding from custom_titles c where c.title = $${FIRST_ROLE + i})) as t${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p, params where p.id = params.user_id and params.use_profile)) as resume
  from jobs j
  where j.title_embedding is not null
),
matched as (
  select s.*, ${roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.t${i}`, ", ")}), 0.0)`} as role_match from sims s
),
own as (
  select count(m.resume)::int as ads, avg(m.resume) as resume_mean, stddev_pop(m.resume) as resume_sd, max(m.role_match) as best${comma}
         ${each((i) => `max(m.t${i}) as best${i}`)}
  from matched m
),
featured as materialized (
  select f.*, params.intercept + ${weight("roleMatch")} * f.role_match + ${weight("roleMatchGap")} * f.role_match_gap
              + ${weight("fitZ")} * f.fit_z + ${weight("hasAd")} * f.has_ad::int as partial
  from (
    select m.id, m.has_ad, m.role_match, m.role_match - o.best as role_match_gap,
           case when m.resume is null or not (o.resume_sd > 0) then 0.0 else (m.resume - o.resume_mean) / o.resume_sd end as fit_z
    from matched m cross join own o
  ) f cross join params
),
${contenders}
levelled as (
  select f.*, x.facts, ${levelGapSql("(x.facts->>'seniority')")} as level_gap
  from facts x join featured f on f.id = x.id cross join params
),
scored as (
  select l.*, 1 / (1 + exp(-least(${LOGIT_LIMIT}, greatest(-${LOGIT_LIMIT}, l.partial + ${levelTermSql("l.level_gap")})))) as p
  from levelled l cross join params
)`;
}

const JOB_FIELDS = (alias: string) =>
  `'job_id', ${alias}.id, 'p', ${alias}.p, 'role_match', ${alias}.role_match, 'role_match_gap', ${alias}.role_match_gap,
   'fit_z', ${alias}.fit_z, 'has_ad', ${alias}.has_ad, 'level_gap', ${alias}.level_gap, 'facts', ${alias}.facts`;

export function shortlistSql(roleCount: number): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  return `${scoredCtes(roleCount, true)},
likely as (
  select count(*)::int as n from scored where p >= 0.5 and id not in (select id from applied)
),
yours as (
  select s.id from scored s where s.id not in (select id from applied)
  order by s.p desc, s.id desc limit greatest((select min_yours from params), (select n from likely))
),
listed as (
  select s.*, s.id in (select id from yours) as in_yours
  from scored s
  where s.id in (select id from yours) or s.id in (select id from applied)
)
select json_build_object(
         'ads', o.ads,
         'resumeMean', o.resume_mean,
         'resumeSd', o.resume_sd,
         'likely', (select n from likely),
         'best', json_build_array(${roles.map((i) => `o.best${i}`).join(", ")})
       ) as stats,
       coalesce((select json_agg(json_build_object(${JOB_FIELDS("l")}, 'in_yours', l.in_yours) order by l.id) from listed l), '[]'::json) as jobs
from own o`;
}

function values({ userId, roles, useProfile, levelAt, formula }: ShortlistArgs): unknown[] {
  return [
    userId,
    useProfile,
    formula.minYours,
    levelAt,
    formula.intercept,
    ...FEATURES.map((feature) => formula.weights[feature]),
    ...roles,
  ];
}

// The user's Yours list and the jobs they applied to, each with its features and p, and what they were worked out from.
export async function loadShortlist(db: Queryable, args: ShortlistArgs): Promise<Shortlist> {
  const { rows } = await db.query<{
    stats: Omit<ShortlistStats, "roles"> & { best: (number | null)[] };
    jobs: ShortlistedJob[];
  }>(shortlistSql(args.roles.length), values(args));
  const { best, ...stats } = rows[0]!.stats;
  return { stats: { ...stats, roles: args.roles.map((title, i) => ({ title, best: best[i] ?? null })) }, jobs: rows[0]!.jobs };
}

// Every open job with its features and p for the user, for retraining the model and checking it.
export async function loadFeatures(db: Queryable, args: ShortlistArgs): Promise<ScoredJob[]> {
  const { rows } = await db.query<ScoredJob>(
    `${scoredCtes(args.roles.length, false)}
     select s.id as job_id, s.p, s.role_match, s.role_match_gap, s.fit_z, s.has_ad, s.level_gap, s.facts from scored s`,
    values(args),
  );
  return rows;
}
