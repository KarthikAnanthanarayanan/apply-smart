import { createHash } from "node:crypto";
import { FEATURES, MAX_SCORE, SCORE_CURVE, SCORE_PIECES, type Feature, type MatchFormula } from "./matchFormula.js";
import type { PersonStage } from "./factChecks.js";
import { roleTitleText } from "./signals.js";

// Every open job scored for one user in one statement against the database, and their matches saved: no vector leaves
// it. Each open job is read once, its summary and title compared with each of the user's roles' and its ad with their
// profile (there's no vector index, and the mean and spread of the user's ads need every job anyway), its evidence total and
// chance of being a good match worked out with the model's weights (matchFormula.ts), then its score: SCORE_CURVE's for
// that total, scaled under windowCap when the user doesn't meet the job's graduation window. Copies of one posting
// score alike. Yours is every job not applied to that scores the cutoff or more, topped up with the next best to
// minYours. Those and the jobs the user applied to are saved to job_matches (a row only when its score changes) and
// every other match not applied to leaves Yours: its row is deleted, or loses its score when it holds what the user did
// with the job (feedback). Sent as SQL from here, built for the number of roles, rather than kept as a database function.

export interface Role {
  title: string; // normalised (normaliseTitle)
  summary: string | null; // as confirming saved it (signals.ts); null while it isn't worked out: no summary similarity then
}

export interface ScoringArgs {
  userId: string;
  roles: Role[];
  useProfile: boolean; // false while the profile's embedding is for text it no longer has: every resumeFitVsYourAverage is 0
  grade: number; // how senior the user is (personGrade), 0 to 5
  stage: PersonStage;
  graduationYear: number | null;
  thisYear: number;
  formula: Pick<MatchFormula, "startingPoint" | "weights" | "minYours" | "cutoff" | "windowCap">;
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
  at?: string; // when the run read the jobs (the database's clock)
}

export interface ScoredJob {
  job_id: string;
  evidence: number; // its evidence total (evidenceTotal), the best of its posting's copies (POSTING)
  chance: number; // of a good match: chanceOfGoodMatch of that evidence
  cap: number; // MAX_SCORE unless the user doesn't meet the job's graduation window (any copy's)
  role_match: number;
  title_match: number;
  resume_fit_vs_your_average: number;
  level_gap: number | null; // grades above the user's (below 0 by how far below it), null when the job states no level
  student_plain_role: boolean;
  internship_after_study: boolean;
  graduate_before_final_year: boolean;
}

// The model's features for a job, as the SQL works them out.
export function featuresOf(job: ScoredJob): Record<Feature, number> {
  const gap = job.level_gap;
  return {
    roleMatch: job.role_match,
    titleMatch: job.title_match,
    resumeFitVsYourAverage: job.resume_fit_vs_your_average,
    levelUnknown: gap === null ? 1 : 0,
    levelTwoAbove: gap !== null && gap >= 2 ? 1 : 0,
    studentPlainRole: job.student_plain_role ? 1 : 0,
    internshipAfterStudy: job.internship_after_study ? 1 : 0,
    graduateBeforeFinalYear: job.graduate_before_final_year ? 1 : 0,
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
  "graduation_year",
  "this_year",
  "window_cap",
  "cutoff",
  "starting_point",
] as const;
const FIXED_TYPES: Record<(typeof FIXED)[number], string> = {
  user_id: "uuid",
  use_profile: "boolean",
  min_yours: "int",
  grade: "int",
  person_stage: "text",
  graduation_year: "int",
  this_year: "int",
  window_cap: "float8",
  cutoff: "float8",
  starting_point: "float8",
};
// A fixed parameter, typed: read straight from the statement's parameters (not the params row), a subquery using it is
// worked out once for the statement rather than once per job.
const fixedParam = (name: (typeof FIXED)[number]) => `$${FIXED.indexOf(name) + 1}::${FIXED_TYPES[name]}`;
const FIRST_ROLE = FIXED.length + FEATURES.length + 1;
const roleSummaryParam = (i: number) => `$${FIRST_ROLE + i}::text`;
const roleTitleParam = (roleCount: number, i: number) => `$${FIRST_ROLE + roleCount + i}::text`;
// An incremental run's parameters after the roles' summaries and titles: since, resume_mean, resume_sd.
const sinceParam = (roleCount: number, k: number) => `$${FIRST_ROLE + 2 * roleCount + k}`;
const EVIDENCE_LIMIT = 50; // past this the chance is 0 or 1 to float precision, and e^x can't overflow

const weight = (feature: Feature) => `params.w_${feature}`;

// A job's grades: the people it suits on the scale personGrade puts the user on. An internship or graduate program
// suits 0, any other entry job 0 or 1, mid 2, senior 3, and a senior job leading a team or an organisation 4 or 5.
const GRADES = `case when j.stage is not null then int4range(0, 0, '[]') when j.level = 'entry' then int4range(0, 1, '[]')
    when j.level = 'mid' then int4range(2, 2, '[]') when j.leads = 'exec' then int4range(5, 5, '[]')
    when j.leads = 'lead' then int4range(4, 4, '[]') when j.level = 'senior' then int4range(3, 3, '[]') end`;

// Which posting a job is a copy of: the same company, title (as normaliseTitle keys it) and place make one posting,
// however its copies' ads differ. A job missing any of them is a posting of its own.
const POSTING = `coalesce(j.company_id::text || '|' || lower(regexp_replace(trim(j.title), '\\s+', ' ', 'g')) || '|'
    || coalesce(j.city, '') || '|' || coalesce(j.state, ''), j.id::text)`;

// A job's grades above the user's (below 0 by how far its highest grade is below theirs, null when it states no level),
// from its grades g.
function levelGapSql(g: string, grade: string): string {
  return `case when ${g} is null then null when lower(${g}) > ${grade} then lower(${g}) - ${grade} when upper(${g}) - 1 < ${grade} then upper(${g}) - 1 - ${grade} else 0 end`;
}

// Whether the job's graduation window (jobFacts' GraduationWindow) takes the user's graduation year: factChecks' rules.
const MEETS_WINDOW = `(
  (g.graduation ? 'from' and g.graduation ? 'to'
     and params.graduation_year between (g.graduation->>'from')::int and (g.graduation->>'to')::int)
  or (g.graduation @> '{"penultimate": true}' and params.graduation_year - params.this_year between 1 and 2)
  or (g.graduation @> '{"finalYear": true}' and params.graduation_year - params.this_year between 0 and 1)
  or (g.graduation ? 'recentYears' and params.graduation_year <= params.this_year
      and params.graduation_year >= params.this_year - (g.graduation->>'recentYears')::int))`;

// The statement's common part: params, applied, then graded: every open job with its features, evidence, chance, cap
// and score.
// Since: only the jobs changed after the last full run, graded against its averages (an incremental run).
function scoredCtes(roleCount: number, since = false): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  const each = (make: (i: number) => string, join = ",\n") => roles.map(make).join(join);
  const comma = roleCount > 0 ? "," : "";
  const roleMatch = roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.s${i}`, ", ")}), 0.0)`;
  const titleMatch = roleCount === 0 ? "0.0::float8" : `coalesce(greatest(${each((i) => `s.t${i}`, ", ")}), 0.0)`;
  return `
with params as (
  select ${FIXED.map((name, i) => `$${i + 1}::${FIXED_TYPES[name]} as ${name}`).join(", ")},
         ${FEATURES.map((feature, i) => `$${FIXED.length + 1 + i}::float8 as w_${feature}`).join(", ")}
),
applied as (
  select m.job_id as id from job_matches m, params where m.user_id = params.user_id and m.applied_at is not null
),
sims as materialized (
  select j.id, ${POSTING} as posting, j.stage, j.graduation,
         ${levelGapSql("grades.g", fixedParam("grade"))} as level_gap,
         ${each((i) => `1 - (j.summary_embedding <=> (select r.embedding from role_summaries r where r.summary = ${roleSummaryParam(i)})) as s${i}`)}${comma}
         ${each((i) => `1 - (te.embedding <=> (select t.embedding from title_embeddings t where t.title = ${roleTitleParam(roleCount, i)})) as t${i}`)}${comma}
         1 - (j.content_embedding <=> (select p.profile_embedding from profiles p where p.id = ${fixedParam("user_id")} and ${fixedParam("use_profile")})) as resume
  from jobs j cross join lateral (select ${GRADES} as g) grades
  left join title_embeddings te on te.title = j.clean_title
  where j.summary_embedding is not null${since ? ` and j.changed_at > ${sinceParam(roleCount, 0)}::timestamptz` : ""}
),
own as (
  ${
    since
      ? `select ${sinceParam(roleCount, 1)}::float8 as resume_mean, ${sinceParam(roleCount, 2)}::float8 as resume_sd`
      : `select count(s.resume)::int as ads, avg(s.resume order by s.id) as resume_mean, stddev_pop(s.resume order by s.id) as resume_sd${comma}
         ${each((i) => `max(s.s${i}) as best${i}`)}
  from sims s`
  }
),
featured as (
  select s.id, s.posting, s.level_gap, s.graduation, ${roleMatch} as role_match, ${titleMatch} as title_match,
         case when s.resume is null or not (o.resume_sd > 0) then 0.0 else (s.resume - o.resume_mean) / o.resume_sd end as resume_fit_vs_your_average,
         (s.stage is null and params.person_stage in ('early', 'final')) as student_plain_role,
         coalesce(s.stage = 'internship' and params.person_stage = 'graduated', false) as internship_after_study,
         coalesce(s.stage = 'graduate' and params.person_stage = 'early', false) as graduate_before_final_year
  from sims s cross join own o cross join params
),
scored as (
  select f.*, least(${EVIDENCE_LIMIT}, greatest(-${EVIDENCE_LIMIT},
           params.starting_point + ${weight("roleMatch")} * f.role_match + ${weight("titleMatch")} * f.title_match
           + ${weight("resumeFitVsYourAverage")} * f.resume_fit_vs_your_average
           + ${weight("levelUnknown")} * (f.level_gap is null)::int
           + ${weight("levelTwoAbove")} * coalesce((f.level_gap >= 2)::int, 0)
           + ${weight("studentPlainRole")} * f.student_plain_role::int
           + ${weight("internshipAfterStudy")} * f.internship_after_study::int
           + ${weight("graduateBeforeFinalYear")} * f.graduate_before_final_year::int)) as own_evidence,
         case when f.graduation is null or params.graduation_year is null or ${MEETS_WINDOW.replaceAll("g.graduation", "f.graduation")}
              then ${MAX_SCORE} else params.window_cap end as own_cap
  from featured f cross join params
),
-- Copies of one posting (POSTING) all take its best copy's evidence and cap, so they score alike.
shared as (
  select c.*, max(c.own_evidence) over copies as evidence, max(c.own_cap) over copies as cap
  from scored c
  window copies as (partition by c.posting)
),
graded as materialized (
  select c.*, 1 / (1 + exp(-c.evidence)) as chance,
         round((${curveSql("c.evidence")} * c.cap / ${MAX_SCORE})::numeric)::smallint as score
  from shared c
)`;
}

// SCORE_CURVE's score for an evidence total, as matchScore works it out.
function curveSql(evidence: string): string {
  const pieces = SCORE_PIECES.toReversed().map(
    ({ from, a, b, c, d }) =>
      `when ${evidence} >= ${from} then ${a} + (${evidence} - ${from}) * (${b} + (${evidence} - ${from}) * (${c} + (${evidence} - ${from}) * ${d}))`,
  );
  return `(case when ${evidence} >= ${SCORE_CURVE.at(-1)![0]} then ${SCORE_CURVE.at(-1)![1]} ${pieces.join(" ")} else ${SCORE_CURVE[0]![1]} end)`;
}

// The statement for this many roles: scores every open job, saving nothing, and gives the matches to
// save (kept: Yours, best first as the list shows a run's matches, then the jobs applied to) with what it found. Saving
// nothing, Postgres can scan the jobs with parallel workers.
function scoringSql(roleCount: number): string {
  const roles = Array.from({ length: roleCount }, (_, i) => i);
  return `${scoredCtes(roleCount)},
ranked as (
  select g.id, g.score, row_number() over (order by g.score desc, g.evidence desc, g.id desc) as rank
  from graded g
  where g.id not in (select id from applied)
),
kept as (
  select r.id, r.score, true as in_yours from ranked r, params
  where r.score >= params.cutoff or r.rank <= params.min_yours
  union all
  select g.id, g.score, false from graded g where g.id in (select id from applied)
)
select json_build_object(
         'best', json_build_array(${roles.map((i) => `o.best${i}`).join(", ")}),
         'ads', o.ads,
         'resumeMean', o.resume_mean,
         'resumeSd', o.resume_sd,
         'at', now(),
         'scored', (select count(*) from graded)::int,
         'overCutoff', (select count(*) from ranked, params where ranked.score >= params.cutoff)::int
       ) as stats,
       (select coalesce(json_agg(json_build_array(k.id, k.score, k.in_yours)
                                 order by k.in_yours desc, k.score desc, k.id desc), '[]')
        from kept k) as kept
from own o`;
}

// Saves these matches of the user, each a row only when its score changes, all stamped with the run's time. How many rows
// it wrote.
const SAVE_SQL = `insert into job_matches as m (user_id, job_id, match_score, scored_at)
  select $1::uuid, k.id, k.score, $4::timestamptz from unnest($2::uuid[], $3::smallint[]) as k (id, score)
  on conflict (user_id, job_id) do update
    set match_score = excluded.match_score, scored_at = excluded.scored_at
    where m.match_score is distinct from excluded.match_score`;

// Takes the user's matches not applied to that this run doesn't keep out of Yours: a row with feedback keeps it and loses
// its score, any other is deleted. How many left Yours.
const REMOVE_SQL = `with gone as (
    delete from job_matches where user_id = $1::uuid and applied_at is null and feedback_at is null and not (job_id = any ($2::uuid[]))
    returning 1
  ), unscored as (
    update job_matches set match_score = null, scored_at = null
    where user_id = $1::uuid and applied_at is null and feedback_at is not null and match_score is not null
      and not (job_id = any ($2::uuid[]))
    returning 1
  )
  select ((select count(*) from gone) + (select count(*) from unscored))::int as removed`;

function values(args: ScoringArgs): unknown[] {
  const fixed: Record<(typeof FIXED)[number], unknown> = {
    user_id: args.userId,
    use_profile: args.useProfile,
    min_yours: args.formula.minYours,
    grade: args.grade,
    person_stage: args.stage,
    graduation_year: args.graduationYear,
    this_year: args.thisYear,
    window_cap: args.formula.windowCap,
    cutoff: args.formula.cutoff,
    starting_point: args.formula.startingPoint,
  };
  return [
    ...FIXED.map((name) => fixed[name]),
    ...FEATURES.map((feature) => args.formula.weights[feature]),
    ...args.roles.map((role) => role.summary),
    ...args.roles.map((role) => roleTitleText(role.title)),
  ];
}

export interface Kept {
  id: string;
  score: number;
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
    kept: [string, number, boolean][];
  }>(scoringSql(args.roles.length), values(args));
  const { stats, kept: keptRows } = rows[0]!;
  const kept: Kept[] = keptRows.map(([id, score, inYours]) => ({ id, score, inYours }));
  const save = async (batch: Kept[]) => {
    const result = (await db.query(SAVE_SQL, [args.userId, batch.map((k) => k.id), batch.map((k) => k.score), at.toISOString()])) as {
      rowCount?: number | null;
    };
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
      const { rows } = await db.query<{ removed: number }>(REMOVE_SQL, [args.userId, kept.map((k) => k.id)]);
      removed = rows[0]?.removed ?? 0;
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
    at: stats.at,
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

// What a full run leaves for the nightly runs after it (profiles.scored_state): the key of everything it scored with,
// when it read the jobs, and its averages, so a run with the same key grades only the jobs changed since alike.
export interface ScoredState {
  key: string;
  at: string;
  resumeMean: number | null;
  resumeSd: number | null;
}

// The key of a run's inputs and model: a run with another key scores every job again.
export const scoringKey = (args: ScoringArgs) =>
  createHash("sha256")
    .update(JSON.stringify(values(args)))
    .digest("hex");

export const stateOf = (args: ScoringArgs, stats: ScoringStats, at: string): ScoredState => ({
  key: scoringKey(args),
  at,
  resumeMean: stats.resumeMean,
  resumeSd: stats.resumeSd,
});

// Grades only the jobs changed since the state's run against its averages: a changed job is saved when it scores the
// cutoff or more, was applied to, or is already a match (graded again in place). Nothing is removed: a full run does
// that. Every other match stays as the full run left it.
function changedSql(roleCount: number): string {
  return `${scoredCtes(roleCount, true)}
select now() as at, (select count(*) from graded)::int as scored,
       (select coalesce(json_agg(json_build_array(g.id, g.score, g.id not in (select id from applied))
                                 order by g.score desc, g.id desc), '[]')
        from graded g, params
        where g.score >= params.cutoff
           or exists (select 1 from job_matches m where m.user_id = params.user_id and m.job_id = g.id
                        and (m.match_score is not null or m.applied_at is not null))) as kept`;
}

export async function scoreChanged(
  db: ScoringDb,
  args: ScoringArgs,
  state: ScoredState,
  { onSaved = async () => {}, at = new Date() }: { onSaved?: (progress: SavingProgress) => unknown; at?: Date } = {},
): Promise<ScoringStats> {
  const { rows } = await (db.queryAll ?? db.query)<{ at: string | Date; scored: number; kept: [string, number, boolean][] }>(
    changedSql(args.roles.length),
    [...values(args), state.at, state.resumeMean, state.resumeSd],
  );
  const row = rows[0]!;
  const kept: Kept[] = row.kept.map(([id, score, inYours]) => ({ id, score, inYours }));
  let saved = 0;
  if (kept.length > 0) {
    const result = (await db.query(SAVE_SQL, [args.userId, kept.map((k) => k.id), kept.map((k) => k.score), at.toISOString()])) as {
      rowCount?: number | null;
    };
    saved = result.rowCount ?? 0;
    await onSaved({ scored: row.scored, saved: kept, found: kept.length });
  }
  const yours = kept.filter((k) => k.inYours).length;
  return {
    at: new Date(row.at).toISOString(),
    best: args.roles.map(() => null),
    ads: 0,
    resumeMean: state.resumeMean,
    resumeSd: state.resumeSd,
    overCutoff: yours,
    yours,
    applied: kept.length - yours,
    saved,
    removed: 0,
  };
}

// Every open job with its features, evidence, chance and cap for the user, saving nothing: for checking the scoring.
export async function loadFeatures(db: Queryable, args: ScoringArgs): Promise<ScoredJob[]> {
  const { rows } = await db.query<ScoredJob>(
    `${scoredCtes(args.roles.length)}
     select g.id as job_id, g.evidence, g.chance, g.cap, g.role_match, g.title_match, g.resume_fit_vs_your_average,
            g.level_gap, g.student_plain_role, g.internship_after_study, g.graduate_before_final_year
     from graded g`,
    values(args),
  );
  return rows;
}
