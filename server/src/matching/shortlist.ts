import { FEATURES, MAX_SCORE, MIN_SCORE, type Feature, type MatchFormula } from "./matchFormula.js";
import type { Home } from "../jobs/location/nearby.js";
import type { PersonStage } from "./factChecks.js";
import { coreWords, type RoleSignals } from "./signals.js";

// Every open job scored for one user in one statement against the database, and their matches saved: no vector leaves
// it. Each open job is read once, its summary and title words compared with each of the user's roles and its ad with
// their profile (there's no vector index, and the user's best summary and the mean and spread of their ads need every job
// anyway), its chance of being a good match worked out with the model's weights (matchFormula.ts), then its score:
// 100p, scaled under the cap of any hard requirement the user doesn't meet. Yours is every job not applied to that
// scores the cutoff or more, topped up with the next best to minYours. Those and the jobs the user applied to are saved
// to job_matches (a row only when its score or matched title changes, so Realtime sends only changes) and every other
// match not applied to is deleted. Sent as SQL from here, built for the number of roles, rather than kept as a database
// function.

export interface Role {
  title: string; // normalised (normaliseTitle)
  // Its words, field and summary (roleSignals), the summary as confirming saved it (null while it isn't worked out: the
  // role then has no summary similarity).
  signals: Omit<RoleSignals, "summary"> & { summary: string | null };
  // What a match nearest this role shows as its matched title: the user's own wording, the intern title they chose for
  // an internship when they have one for this role, and its plain title for any other job.
  shown: { internship: string; other: string };
}

export interface ScoringArgs {
  userId: string;
  roles: Role[];
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every resumeFitVsYourAverage is 0
  grade: number; // how senior the user is (personGrade), 0 to 5
  stage: PersonStage;
  missingCredentials: string[]; // the capping credentials (CAPPING_CREDENTIALS) the profile doesn't show
  graduationYear: number | null;
  thisYear: number;
  home: Home | null; // where they live; null when their resume doesn't say, and then every job counts as near them
  formula: Pick<MatchFormula, "startingPoint" | "weights" | "minYours" | "cutoff" | "credentialCap" | "windowCap">;
}

export interface ScoringStats {
  best: (number | null)[]; // each role's best job summary similarity; null when the role's summary has no embedding
  ads: number; // open jobs with an ad
  resumeMean: number | null; // the mean of the user's resume similarities over every ad: a resumeFitVsYourAverage of 0
  resumeSd: number | null; // their standard deviation: a resumeFitVsYourAverage of 1 above the mean
  overCutoff: number; // jobs not applied to scoring the cutoff or more
  yours: number; // jobs in Yours
  applied: number;
  saved: number; // matches new or graded differently
  removed: number; // matches off Yours, deleted
}

export interface ScoredJob {
  job_id: string;
  chance: number; // of a good match: chanceOfGoodMatch
  cap: number; // MAX_SCORE when the job asks for nothing the user lacks
  role_match: number;
  role_match_gap: number;
  resume_fit_vs_your_average: number;
  has_ad: boolean;
  title_word_overlap: number;
  field_match: boolean;
  level_gap: number | null; // levels above the user's (below 0 by how far below it), null when the job states none
  stage_preferred: boolean;
  stage_other: boolean;
  internship_after_study: boolean;
  student_plain_role: boolean;
  near_you: boolean;
  in_your_state: boolean;
  place_unknown: boolean;
  level_unknown_for_beginner: boolean;
}

// The model's features for a job, as the SQL works them out, its level one-hot.
export function featuresOf(job: ScoredJob): Record<Feature, number> {
  const gap = job.level_gap;
  return {
    roleMatch: job.role_match,
    roleMatchGap: job.role_match_gap,
    resumeFitVsYourAverage: job.resume_fit_vs_your_average,
    hasAd: job.has_ad ? 1 : 0,
    levelBelow: gap !== null && gap < 0 ? 1 : 0,
    levelFits: gap === 0 ? 1 : 0,
    levelOneAbove: gap === 1 ? 1 : 0,
    levelTwoAbove: gap !== null && gap >= 2 ? 1 : 0,
    levelThreeAbove: gap !== null && gap >= 3 ? 1 : 0,
    titleWordOverlap: job.title_word_overlap,
    fieldMatch: job.field_match ? 1 : 0,
    stagePreferred: job.stage_preferred ? 1 : 0,
    stageOther: job.stage_other ? 1 : 0,
    internshipAfterStudy: job.internship_after_study ? 1 : 0,
    studentPlainRole: job.student_plain_role ? 1 : 0,
    levelUnknown: gap === null ? 1 : 0,
    nearYou: job.near_you ? 1 : 0,
    inYourState: job.in_your_state ? 1 : 0,
    placeUnknown: job.place_unknown ? 1 : 0,
    levelTwoBelow: gap !== null && gap <= -2 ? 1 : 0,
    levelUnknownForBeginner: job.level_unknown_for_beginner ? 1 : 0,
  };
}

export interface Queryable {
  query: <R extends object>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
}

const FIXED = [
  "user_id",
  "use_profile",
  "min_yours",
  "grade",
  "person_stage",
  "missing_credentials",
  "graduation_year",
  "this_year",
  "credential_cap",
  "window_cap",
  "cutoff",
  "starting_point",
  "core_words",
  "has_home",
  "home_state",
  "home_places",
  "remote_only",
] as const;
const FIXED_TYPES: Record<(typeof FIXED)[number], string> = {
  user_id: "uuid",
  use_profile: "boolean",
  min_yours: "int",
  grade: "int",
  person_stage: "text",
  missing_credentials: "text[]",
  graduation_year: "int",
  this_year: "int",
  credential_cap: "float8",
  window_cap: "float8",
  cutoff: "float8",
  starting_point: "float8",
  core_words: "text[]",
  has_home: "boolean",
  home_state: "text",
  home_places: "text[]",
  remote_only: "boolean",
};
// A fixed parameter, typed: read straight from the statement's parameters (not the params row), a subquery using it is
// worked out once for the statement rather than once per job.
const fixedParam = (name: (typeof FIXED)[number]) => `$${FIXED.indexOf(name) + 1}::${FIXED_TYPES[name]}`;
const ROLE_FIELDS = ["words", "field", "summary", "shown_internship", "shown_other"] as const;
const FIRST_ROLE = FIXED.length + FEATURES.length + 1;
const roleParam = (i: number, which: (typeof ROLE_FIELDS)[number]) =>
  `$${FIRST_ROLE + ROLE_FIELDS.length * i + ROLE_FIELDS.indexOf(which)}`;
const EVIDENCE_LIMIT = 50; // past this the chance is 0 or 1 to float precision, and e^x can't overflow

const weight = (feature: Feature) => `params.w_${feature}`;

// What a job's level adds to its evidence total.
function levelTermSql(gap: string): string {
  const flag = (condition: string) => `coalesce((${condition})::int, 0)`;
  return (
    `${weight("levelBelow")} * ${flag(`${gap} < 0`)} + ${weight("levelFits")} * ${flag(`${gap} = 0`)}` +
    ` + ${weight("levelOneAbove")} * ${flag(`${gap} = 1`)} + ${weight("levelTwoAbove")} * ${flag(`${gap} >= 2`)}` +
    ` + ${weight("levelThreeAbove")} * ${flag(`${gap} >= 3`)}`
  );
}

// A job's grades: the people it suits on the scale personGrade puts the user on. An internship or graduate program
// suits 0, any other entry job 0 or 1, mid 2, senior 3, and a senior job leading a team or an organisation 4 or 5.
const GRADES = `case when j.stage is not null then int4range(0, 0, '[]') when j.level = 'entry' then int4range(0, 1, '[]')
    when j.level = 'mid' then int4range(2, 2, '[]') when j.leads = 'exec' then int4range(5, 5, '[]')
    when j.leads = 'lead' then int4range(4, 4, '[]') when j.level = 'senior' then int4range(3, 3, '[]') end`;

// A job's grades above the user's (below 0 by how far its highest grade is below theirs, null when it states no level),
// from its grades g.
function levelGapSql(g: string, grade: string): string {
  return `case when ${g} is null then null when lower(${g}) > ${grade} then lower(${g}) - ${grade} when upper(${g}) - 1 < ${grade} then upper(${g}) - 1 - ${grade} else 0 end`;
}

// The share of role i's words (count of them) the job's title has (wordOverlap in signals.ts), 0 for a role of no
// words (whose parameter is still read, so it has a type): each word tested on its own.
function wordOverlapSql(i: number, count: number): string {
  const words = `${roleParam(i, "words")}::text[]`;
  if (count === 0) return `(0.0 * cardinality(${words}))::float8`;
  const hits = Array.from({ length: count }, (_, k) => `coalesce(((${words})[${k + 1}] = any (j.title_words))::int, 0)`);
  return `case when j.title_words && ${words} then (${hits.join(" + ")})::float8 / ${count} else 0.0 end`;
}

// The index of the role the job's summary is nearest (the first such role on a tie, 0 for one without an embedding).
function nearestSql(roleCount: number): string {
  const t = (i: number) => `coalesce(s.s${i}, -2)`;
  if (roleCount <= 1) return "0";
  const branches = Array.from({ length: roleCount - 1 }, (_, i) => {
    const beats = Array.from({ length: roleCount - i - 1 }, (_, k) => `${t(i)} >= ${t(i + k + 1)}`).join(" and ");
    return `when ${beats} then ${i}`;
  });
  return `case ${branches.join(" ")} else ${roleCount - 1} end`;
}

// role i's parameter, of the role the job is nearest.
function ofNearest(roleCount: number, which: (typeof ROLE_FIELDS)[number]): string {
  if (roleCount === 0) return "null::text";
  const cases = Array.from({ length: roleCount }, (_, i) => `when ${i} then ${roleParam(i, which)}::text`);
  return `(case m.nearest ${cases.join(" ")} end)`;
}

// Whether the job's graduation window (jobFacts' GraduationWindow) takes the user's graduation year: factChecks' rules.
const MEETS_WINDOW = `(
  (g.graduation ? 'from' and g.graduation ? 'to'
     and params.graduation_year between (g.graduation->>'from')::int and (g.graduation->>'to')::int)
  or (g.graduation @> '{"penultimate": true}' and params.graduation_year - params.this_year between 1 and 2)
  or (g.graduation @> '{"finalYear": true}' and params.graduation_year - params.this_year between 0 and 1)
  or (g.graduation ? 'recentYears' and params.graduation_year <= params.this_year
      and params.graduation_year >= params.this_year - (g.graduation->>'recentYears')::int))`;

// The statement's common part: params, applied, then scored: every open job with its features, chance, cap and score.
function scoredCtes(wordCounts: number[]): string {
  const roleCount = wordCounts.length;
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const comma = roleCount > 0 ? "," : "";
  const greatest = (column: string) =>
    roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.${column}${i}`, ", ")}), 0.0)`;
  return `
with params as (
  select ${FIXED.map((name, i) => `$${i + 1}::${FIXED_TYPES[name]} as ${name}`).join(", ")},
         ${FEATURES.map((feature, i) => `$${FIXED.length + 1 + i}::float8 as w_${feature}`).join(", ")}
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
sims as materialized (
  select j.id, j.content_embedding is not null as has_ad, j.title_field, j.title_words, j.stage,
         coalesce(j.work_mode = 'remote', false) as remote, j.city || '|' || j.state as place, j.state, j.leads, j.credentials, j.graduation,
         ${levelGapSql("grades.g", fixedParam("grade"))} as level_gap,
         ${roleCount === 0 ? "0.0::float8" : `greatest(${each((i) => wordOverlapSql(i, wordCounts[i]!), ", ")})`} as title_word_overlap,
         ${each((i) => `1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ${roleParam(i, "summary")})) as s${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = ${fixedParam("user_id")} and ${fixedParam("use_profile")})) as resume
  from jobs j cross join lateral (select ${GRADES} as g) grades
  where j.summary_embedding is not null
),
matched as (
  select s.id, s.has_ad, s.resume, s.level_gap, s.stage, s.credentials, s.graduation, s.title_field, s.title_words,
         s.remote, s.place, s.state,
         coalesce(s.title_word_overlap, 0.0) as title_word_overlap,
         ${each((i) => `s.s${i}`, ", ")}${comma}
         ${greatest("s")} as role_match,
         ${nearestSql(roleCount)} as nearest
  from sims s
),
own as (
  select count(m.resume)::int as ads, avg(m.resume order by m.id) as resume_mean, stddev_pop(m.resume order by m.id) as resume_sd,
         max(m.role_match) as best${comma}
         ${each((i) => `max(m.s${i}) as best${i}`)}
  from matched m
),
featured as (
  select m.id, m.has_ad, m.role_match, m.role_match - o.best as role_match_gap,
         m.title_word_overlap, m.level_gap, m.credentials, m.graduation,
         coalesce(m.title_field = ${ofNearest(roleCount, "field")}, false) as field_match,
         case when m.resume is null or not (o.resume_sd > 0) then 0.0 else (m.resume - o.resume_mean) / o.resume_sd end as resume_fit_vs_your_average,
         coalesce(((m.stage = 'internship' and params.person_stage = 'early') or (m.stage = 'graduate' and params.person_stage = 'final'))
                  and m.title_field = ${ofNearest(roleCount, "field")} and m.title_words && params.core_words, false)
           as stage_preferred,
         coalesce((m.stage = 'graduate' and params.person_stage = 'early') or (m.stage = 'internship' and params.person_stage = 'final'), false)
           as stage_other,
         coalesce(m.stage = 'internship' and params.person_stage = 'graduated', false) as internship_after_study,
         (m.stage is null and params.person_stage in ('early', 'final')) as student_plain_role,
         -- Where the job is against where the user lives. Without a home every job counts as near; wanting remote work
         -- only, only a remote job does; otherwise a remote job or one within commuting distance (nearby.ts).
         case when not params.has_home then true when params.remote_only then m.remote
              else m.remote or coalesce(m.place = any (params.home_places), false) end as near_you,
         case when not params.has_home then true when params.remote_only then m.remote
              else m.remote or coalesce(m.state = params.home_state, false) end as in_your_state,
         (params.has_home and not params.remote_only and not m.remote and m.state is null) as place_unknown,
         (m.level_gap is null and params.grade <= 1) as level_unknown_for_beginner,
         case when m.stage = 'internship' then ${ofNearest(roleCount, "shown_internship")} else ${ofNearest(roleCount, "shown_other")} end
           as matched_title
  from matched m cross join own o cross join params
),
scored as (
  select f.*, 1 / (1 + exp(-least(${EVIDENCE_LIMIT}, greatest(-${EVIDENCE_LIMIT},
           params.starting_point + ${weight("roleMatch")} * f.role_match + ${weight("roleMatchGap")} * f.role_match_gap
           + ${weight("resumeFitVsYourAverage")} * f.resume_fit_vs_your_average + ${weight("hasAd")} * f.has_ad::int
           + ${weight("titleWordOverlap")} * f.title_word_overlap
           + ${weight("fieldMatch")} * f.field_match::int + ${levelTermSql("f.level_gap")}
           + ${weight("stagePreferred")} * f.stage_preferred::int + ${weight("stageOther")} * f.stage_other::int
           + ${weight("internshipAfterStudy")} * f.internship_after_study::int
           + ${weight("studentPlainRole")} * f.student_plain_role::int
           + ${weight("levelUnknown")} * (f.level_gap is null)::int
           + ${weight("nearYou")} * f.near_you::int + ${weight("inYourState")} * f.in_your_state::int
           + ${weight("placeUnknown")} * f.place_unknown::int
           + ${weight("levelTwoBelow")} * coalesce((f.level_gap <= -2)::int, 0)
           + ${weight("levelUnknownForBeginner")} * f.level_unknown_for_beginner::int)))) as chance
  from featured f cross join params
),
capped as (
  select g.*,
         least(case when g.credentials && params.missing_credentials then params.credential_cap else ${MAX_SCORE} end,
               case when g.graduation is null or params.graduation_year is null or ${MEETS_WINDOW} then ${MAX_SCORE}
                    else params.window_cap end) as cap
  from scored g cross join params
),
graded as materialized (
  select c.*, round(least(${MAX_SCORE}, greatest(${MIN_SCORE},
           least(${MAX_SCORE}, greatest(${MIN_SCORE}, 100 * c.chance)) * c.cap / ${MAX_SCORE}))::numeric)::smallint as score
  from capped c
)`;
}

// The statement for roles of these numbers of words: scores every open job, saving nothing, and gives the matches to
// save (kept: Yours, best first as the list shows a run's matches, then the jobs applied to) with what it found. Saving
// nothing, Postgres can scan the jobs with parallel workers.
function scoringSql(wordCounts: number[]): string {
  const roles = Array.from({ length: wordCounts.length }, (_, i) => i);
  return `${scoredCtes(wordCounts)},
ranked as (
  select g.id, g.score, g.matched_title, row_number() over (order by g.score desc, g.chance desc, g.id desc) as rank
  from graded g
  where g.id not in (select id from applied)
),
kept as (
  select r.id, r.score, r.matched_title, true as in_yours from ranked r, params
  where r.score >= params.cutoff or r.rank <= params.min_yours
  union all
  select g.id, g.score, g.matched_title, false from graded g where g.id in (select id from applied)
)
select json_build_object(
         'best', json_build_array(${roles.map((i) => `o.best${i}`).join(", ")}),
         'ads', o.ads,
         'resumeMean', o.resume_mean,
         'resumeSd', o.resume_sd,
         'scored', (select count(*) from graded)::int,
         'overCutoff', (select count(*) from ranked, params where ranked.score >= params.cutoff)::int
       ) as stats,
       (select coalesce(json_agg(json_build_array(k.id, k.score, k.matched_title, k.in_yours)
                                 order by k.in_yours desc, k.score desc, k.id desc), '[]')
        from kept k) as kept
from own o`;
}

// Saves these matches of the user, each a row only when its score or matched title changes (so Realtime sends only
// changes), all stamped with the run's time. How many rows it wrote.
const SAVE_SQL = `insert into job_matches as m (user_id, job_id, match_score, matched_title, scored_at)
  select $1::uuid, k.id, k.score, k.title, $5::timestamptz from unnest($2::uuid[], $3::smallint[], $4::text[]) as k (id, score, title)
  on conflict (user_id, job_id) do update
    set match_score = excluded.match_score, matched_title = excluded.matched_title, scored_at = excluded.scored_at
    where m.match_score is distinct from excluded.match_score or m.matched_title is distinct from excluded.matched_title`;

// Deletes the user's matches not applied to that this run doesn't keep.
const REMOVE_SQL = `delete from job_matches where user_id = $1::uuid and applied_at is null and not (job_id = any ($2::uuid[]))`;

function values(args: ScoringArgs): unknown[] {
  const fixed: Record<(typeof FIXED)[number], unknown> = {
    user_id: args.userId,
    use_profile: args.useProfile,
    min_yours: args.formula.minYours,
    grade: args.grade,
    person_stage: args.stage,
    missing_credentials: args.missingCredentials,
    graduation_year: args.graduationYear,
    this_year: args.thisYear,
    credential_cap: args.formula.credentialCap,
    window_cap: args.formula.windowCap,
    cutoff: args.formula.cutoff,
    starting_point: args.formula.startingPoint,
    core_words: [...new Set(args.roles.flatMap((role) => coreWords(role.signals.words)))],
    has_home: args.home !== null,
    home_state: args.home?.state ?? null,
    home_places: args.home?.places ?? [],
    remote_only: args.home?.remoteOnly ?? false,
  };
  return [
    ...FIXED.map((name) => fixed[name]),
    ...FEATURES.map((feature) => args.formula.weights[feature]),
    ...args.roles.flatMap((role) => [
      role.signals.words,
      role.signals.field,
      role.signals.summary,
      role.shown.internship,
      role.shown.other,
    ]),
  ];
}

const wordCounts = (args: ScoringArgs) => args.roles.map((role) => role.signals.words.length);

export interface Kept {
  id: string;
  score: number;
  matchedTitle: string | null;
  inYours: boolean;
}

// What a run tells as it saves: matches saved (best first within each batch: the first batch is the best FIRST_SAVED of
// Yours) and how many of all it keeps are saved so far.
export interface SavingProgress {
  scored: number; // open jobs the run scored
  saved: Kept[]; // this batch
  found: number; // matches saved so far, this batch included
}

const FIRST_SAVED = 30; // saved and told first, so the best cards show at once
const BATCH = 100; // matches saved by each later statement

// The database: queryAll runs the scoring statement, which reads every open job (queryInParallel lets it use parallel
// workers); query runs the saves, up to concurrency at once (each on its own pooled connection).
interface ScoringDb extends Queryable {
  queryAll?: Queryable["query"];
}

// Scores every open job for the user and saves their matches: the best FIRST_SAVED of Yours first, then the rest in
// batches, up to concurrency statements at once, while their matches no longer kept are deleted. onSaved hears of
// each batch once it's saved. What it found and did.
export async function scoreAndSave(
  db: ScoringDb,
  args: ScoringArgs,
  {
    onSaved = async () => {},
    concurrency = 1,
    at = new Date(),
  }: { onSaved?: (progress: SavingProgress) => unknown; concurrency?: number; at?: Date } = {},
): Promise<ScoringStats> {
  const { rows } = await (db.queryAll ?? db.query)<{
    stats: Omit<ScoringStats, "yours" | "applied" | "saved" | "removed"> & { scored: number };
    kept: [string, number, string | null, boolean][];
  }>(scoringSql(wordCounts(args)), values(args));
  const { stats, kept: keptRows } = rows[0]!;
  const kept: Kept[] = keptRows.map(([id, score, matchedTitle, inYours]) => ({ id, score, matchedTitle, inYours }));
  const save = async (batch: Kept[]) => {
    const result = (await db.query(SAVE_SQL, [
      args.userId,
      batch.map((k) => k.id),
      batch.map((k) => k.score),
      batch.map((k) => k.matchedTitle),
      at.toISOString(),
    ])) as { rowCount?: number | null };
    return result.rowCount ?? 0;
  };

  const yours = kept.filter((k) => k.inYours).length;
  const batches = [kept.slice(0, Math.min(FIRST_SAVED, yours))];
  for (let start = batches[0]!.length; start < kept.length; start += BATCH) batches.push(kept.slice(start, start + BATCH));
  let saved = 0;
  let found = 0;
  const tell = async (batch: Kept[]) => {
    found += batch.length;
    await onSaved({ scored: stats.scored, saved: batch, found });
  };

  saved += await save(batches[0]!);
  await tell(batches[0]!);
  // The rest, and the deletion, share the pool: up to concurrency statements at once, each batch told as it's saved.
  let removed = 0;
  const tasks: (() => Promise<void>)[] = [
    async () => {
      const result = (await db.query(REMOVE_SQL, [args.userId, kept.map((k) => k.id)])) as { rowCount?: number | null };
      removed = result.rowCount ?? 0;
    },
    ...batches.slice(1).map((batch) => async () => {
      const written = await save(batch); // not saved += await: the batches run at once
      saved += written;
      await tell(batch);
    }),
  ];
  await inParallel(tasks, concurrency);
  return {
    best: stats.best,
    ads: stats.ads,
    resumeMean: stats.resumeMean,
    resumeSd: stats.resumeSd,
    overCutoff: stats.overCutoff,
    yours,
    applied: kept.length - yours,
    saved,
    removed,
  };
}

// Runs the tasks in order, up to limit at once. After a failure no more start, and it throws the first failure once the
// running ones have ended.
export async function inParallel(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failed = false;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, async () => {
    while (next < tasks.length && !failed) {
      try {
        await tasks[next++]!();
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  const results = await Promise.allSettled(lanes);
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
}

// Every open job with its features, chance and cap for the user, saving nothing: for checking the scoring.
export async function loadFeatures(db: Queryable, args: ScoringArgs): Promise<ScoredJob[]> {
  const { rows } = await db.query<ScoredJob>(
    `${scoredCtes(wordCounts(args))}
     select g.id as job_id, g.chance, g.cap, g.role_match, g.role_match_gap, g.resume_fit_vs_your_average, g.has_ad, g.title_word_overlap,
            g.field_match, g.level_gap, g.stage_preferred, g.stage_other, g.internship_after_study,
            g.student_plain_role, g.near_you, g.in_your_state, g.place_unknown,
            g.level_unknown_for_beginner
     from graded g`,
    values(args),
  );
  return rows;
}
