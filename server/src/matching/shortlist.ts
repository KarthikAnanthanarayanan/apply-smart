import { SENIORITY_LEVELS } from "./factChecks.js";
import { FEATURES, type Feature, type MatchFormula } from "./matchFormula.js";
import type { RoleSignals } from "./signals.js";

// Every open job's features and chance of being a good match for one user (matchFormula.ts has the model), worked out
// in one statement against the database, and the jobs that make their Yours list. No vector leaves it. Every open job
// is read once, its title and summary compared with each of the user's roles and its ad with their profile: there's no
// vector index, and the user's best title and the mean and spread of their ads need every job anyway. Sent as SQL from
// here rather than kept as a database function.

export interface ShortlistArgs {
  userId: string;
  roles: string[]; // normalised, as custom_titles keys them
  signals: RoleSignals[]; // each role's words, field and summary (roleSignals), in the order of roles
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
  title_word_overlap: number;
  role_summary_match: number;
  field_match: boolean;
  level_gap: number | null; // levels above the user's (-1 below it), null when the job states none
  facts: unknown;
}

// The model's features for a job, as the SQL works them out, its level one-hot.
export function featuresOf(job: ScoredJob): Record<Feature, number> {
  const gap = job.level_gap;
  return {
    roleMatch: job.role_match,
    roleMatchGap: job.role_match_gap,
    fitZ: job.fit_z,
    hasAd: job.has_ad ? 1 : 0,
    levelBelow: gap !== null && gap < 0 ? 1 : 0,
    levelFits: gap === 0 ? 1 : 0,
    levelOneAbove: gap === 1 ? 1 : 0,
    levelTwoAbove: gap !== null && gap >= 2 ? 1 : 0,
    titleWordOverlap: job.title_word_overlap,
    levelThreeAbove: gap !== null && gap >= 3 ? 1 : 0,
    roleSummaryMatch: job.role_summary_match,
    fieldMatch: job.field_match ? 1 : 0,
  };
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

// $1 user, $2 use the profile, $3 minimum Yours, $4 the user's level, $5 intercept, then the weights in FEATURES order,
// then for each role its title, words, field and summary (ROLE_PARAMS of them)
const FIRST_ROLE = 6 + FEATURES.length;
const ROLE_PARAMS = 4;
const roleParam = (i: number, which: "title" | "words" | "field" | "summary") =>
  `$${FIRST_ROLE + ROLE_PARAMS * i + ["title", "words", "field", "summary"].indexOf(which)}`;
const LOGIT_LIMIT = 50; // past this p is 0 or 1 to float precision, and e^x can't overflow

const weight = (feature: (typeof FEATURES)[number]) => `params.w_${feature}`;

// A job's levels above the user's (-1 below it, null stating none), from its seniority and the user's level (an index of
// LEVELS): SENIORITY_LEVELS in SQL.
function levelGapSql(seniority: string, levelAt: string): string {
  const ranges = Object.entries(SENIORITY_LEVELS).map(
    ([name, [low, high]]) =>
      `when '${name}' then case when ${levelAt} < ${low} then ${low} - ${levelAt} when ${levelAt} > ${high} then -1 else 0 end`,
  );
  return `(case ${seniority} ${ranges.join(" ")} end)`;
}

// What a job's level adds to its logit.
function levelTermSql(gap: string): string {
  const flag = (condition: string) => `coalesce((${condition})::int, 0)`;
  return (
    `${weight("levelBelow")} * ${flag(`${gap} < 0`)} + ${weight("levelFits")} * ${flag(`${gap} = 0`)}` +
    ` + ${weight("levelOneAbove")} * ${flag(`${gap} = 1`)} + ${weight("levelTwoAbove")} * ${flag(`${gap} >= 2`)}` +
    ` + ${weight("levelThreeAbove")} * ${flag(`${gap} >= 3`)}`
  );
}

// The share of role i's words (count of them) the job's title has (wordOverlap in signals.ts), 0 for a role of no
// words (whose parameter is still read, so it has a type): each word tested on its own.
function wordOverlapSql(i: number, count: number): string {
  const words = `${roleParam(i, "words")}::text[]`;
  if (count === 0) return `(0.0 * cardinality(${words}))`;
  const hits = Array.from({ length: count }, (_, k) => `coalesce(((${words})[${k + 1}] = any (j.title_words))::int, 0)`);
  return `case when j.title_words && ${words} then (${hits.join(" + ")})::float8 / ${count} else 0.0 end`;
}

// Whether the job's title field is that of the role its title is nearest (the first such role on a tie).
function fieldMatchSql(roleCount: number): string {
  if (roleCount === 0) return "false";
  const t = (i: number) => `coalesce(s.t${i}, -2)`;
  const branches = Array.from({ length: roleCount - 1 }, (_, i) => {
    const beats = Array.from({ length: roleCount - i - 1 }, (_, k) => `${t(i)} >= ${t(i + k + 1)}`).join(" and ");
    return `when ${beats} then ${roleParam(i, "field")}::text`;
  });
  const nearest =
    roleCount === 1 ? `${roleParam(0, "field")}::text` : `case ${branches.join(" ")} else ${roleParam(roleCount - 1, "field")}::text end`;
  return `coalesce(s.title_field = ${nearest}, false)`;
}

// The statements' common part: params, applied, own (the user's bests and ads), then scored: every open job with its
// features and p. A job's level comes from its seniority column (its facts' seniority), so no stored ad is read here:
// the facts of a listed job are read as it's listed.
function scoredCtes(wordCounts: number[]): string {
  const roleCount = wordCounts.length;
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const comma = roleCount > 0 ? "," : "";
  return `
with params as (
  select $1::uuid as user_id, $2::boolean as use_profile, $3::int as min_yours, $4::int as level_at, $5::float8 as intercept,
         ${FEATURES.map((feature, i) => `$${6 + i}::float8 as w_${feature}`).join(", ")}
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
sims as materialized (
  select j.id, j.content_embedding is not null as has_ad, j.title_field, ${levelGapSql("j.seniority", "$4::int")} as level_gap,
         ${roleCount === 0 ? "0.0::float8" : `greatest(${each((i) => wordOverlapSql(i, wordCounts[i]!), ", ")})`} as title_word_overlap,
         ${each((i) => `1 - (j.title_embedding <=> (select c.embedding from custom_titles c where c.title = ${roleParam(i, "title")})) as t${i}`)}${comma}
         ${each((i) => `1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ${roleParam(i, "summary")})) as s${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p, params where p.id = params.user_id and params.use_profile)) as resume
  from jobs j
  where j.title_embedding is not null
),
matched as (
  select s.id, s.has_ad, s.resume, s.level_gap, coalesce(s.title_word_overlap, 0.0) as title_word_overlap,
         ${each((i) => `s.t${i}`, ", ")}${comma}
         ${roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.t${i}`, ", ")}), 0.0)`} as role_match,
         ${roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.s${i}`, ", ")}), 0.0)`} as role_summary_match,
         ${fieldMatchSql(roleCount)} as field_match
  from sims s
),
own as (
  select count(m.resume)::int as ads, avg(m.resume) as resume_mean, stddev_pop(m.resume) as resume_sd, max(m.role_match) as best${comma}
         ${each((i) => `max(m.t${i}) as best${i}`)}
  from matched m
),
featured as (
  select m.id, m.has_ad, m.role_match, m.role_match - o.best as role_match_gap,
         m.title_word_overlap, m.role_summary_match, m.field_match,
         case when m.resume is null or not (o.resume_sd > 0) then 0.0 else (m.resume - o.resume_mean) / o.resume_sd end as fit_z,
         m.level_gap
  from matched m cross join own o cross join params
),
scored as materialized (
  select f.*, 1 / (1 + exp(-least(${LOGIT_LIMIT}, greatest(-${LOGIT_LIMIT},
           params.intercept + ${weight("roleMatch")} * f.role_match + ${weight("roleMatchGap")} * f.role_match_gap
           + ${weight("fitZ")} * f.fit_z + ${weight("hasAd")} * f.has_ad::int
           + ${weight("titleWordOverlap")} * f.title_word_overlap + ${weight("roleSummaryMatch")} * f.role_summary_match
           + ${weight("fieldMatch")} * f.field_match::int + ${levelTermSql("f.level_gap")})))) as p
  from featured f cross join params
)`;
}

const JOB_FIELDS = (alias: string) =>
  `'job_id', ${alias}.id, 'p', ${alias}.p, 'role_match', ${alias}.role_match, 'role_match_gap', ${alias}.role_match_gap,
   'fit_z', ${alias}.fit_z, 'has_ad', ${alias}.has_ad, 'title_word_overlap', ${alias}.title_word_overlap,
   'role_summary_match', ${alias}.role_summary_match, 'field_match', ${alias}.field_match, 'level_gap', ${alias}.level_gap,
   'facts', (select j.raw_data->'facts' from jobs j where j.id = ${alias}.id)`;

// The statement for roles of these numbers of words.
export function shortlistSql(wordCounts: number[]): string {
  const roles = Array.from({ length: wordCounts.length }, (_, i) => i);
  return `${scoredCtes(wordCounts)},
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

function values({ userId, roles, signals, useProfile, levelAt, formula }: ShortlistArgs): unknown[] {
  return [
    userId,
    useProfile,
    formula.minYours,
    levelAt,
    formula.intercept,
    ...FEATURES.map((feature) => formula.weights[feature]),
    ...roles.flatMap((title, i) => [title, signals[i]!.words, signals[i]!.field, signals[i]!.summary]),
  ];
}

const wordCounts = (args: ShortlistArgs) => args.signals.map((role) => role.words.length);

// The user's Yours list and the jobs they applied to, each with its features and p, and what they were worked out from.
export async function loadShortlist(db: Queryable, args: ShortlistArgs): Promise<Shortlist> {
  const { rows } = await db.query<{
    stats: Omit<ShortlistStats, "roles"> & { best: (number | null)[] };
    jobs: ShortlistedJob[];
  }>(shortlistSql(wordCounts(args)), values(args));
  const { best, ...stats } = rows[0]!.stats;
  return { stats: { ...stats, roles: args.roles.map((title, i) => ({ title, best: best[i] ?? null })) }, jobs: rows[0]!.jobs };
}

// Every open job with its features and p for the user, for retraining the model and checking it.
export async function loadFeatures(db: Queryable, args: ShortlistArgs): Promise<ScoredJob[]> {
  const { rows } = await db.query<ScoredJob>(
    `${scoredCtes(wordCounts(args))}
     select s.id as job_id, s.p, s.role_match, s.role_match_gap, s.fit_z, s.has_ad, s.title_word_overlap, s.role_summary_match,
            s.field_match, s.level_gap, j.raw_data->'facts' as facts
     from scored s join jobs j on j.id = s.id`,
    values(args),
  );
  return rows;
}
