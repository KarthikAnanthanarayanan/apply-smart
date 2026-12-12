import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { MATCH_FORMULA, FEATURES, matchScore, evidenceTotal, type Feature } from "../matchFormula.js";
import {
  inParallel,
  loadFeatures,
  scoreAndSave,
  scoreChanged,
  type Role,
  type SavingProgress,
  type ScoredJob,
  type ScoringArgs,
} from "../shortlist.js";

const { DATABASE_URL } = process.env;

// Axes: "nurse" and "astronaut" are each one axis, "midwife" is 0.6 nurse and 0.8 the next axis (so one job's summary
// can be near both), and each profile is one axis. A job's summary and ad are made of them.
const NURSE = 0;
const MIDWIFE_AXIS = 1;
const ASTRONAUT = 2;
const USER_PROFILE = 10;
const OTHER_PROFILE = 11;

// A unit vector with these components, the rest of its length on the last axis, which no role or profile has.
function vec(parts: Record<number, number>, dimensions = 768): string {
  const values = new Array<number>(dimensions).fill(0);
  let sum = 0;
  for (const [axis, value] of Object.entries(parts)) {
    values[Number(axis)] = value;
    sum += value ** 2;
  }
  if (sum > 1 + 1e-9) throw new Error(`components longer than a unit vector: ${JSON.stringify(parts)}`);
  values[dimensions - 1] = Math.sqrt(Math.max(0, 1 - sum));
  return `[${values.join(",")}]`;
}

// A job summary this similar to each role's: to "midwife", by default, only what its nurse part gives.
function title({ nurse = 0, midwife = 0.6 * nurse, astronaut = 0 }: { nurse?: number; midwife?: number; astronaut?: number }) {
  return { [NURSE]: nurse, [MIDWIFE_AXIS]: (midwife - 0.6 * nurse) / 0.8, [ASTRONAUT]: astronaut };
}

// The model's features for a job, as the SQL works them out.
const featuresOf = (job: ScoredJob): Record<Feature, number> => ({
  roleMatch: job.role_match,
  titleMatch: job.title_match,
  resumeFitVsYourAverage: job.resume_fit_vs_your_average,
  notYourLevel: job.not_your_level ? 1 : 0,
});

const close = (actual: number | null | undefined, expected: number, message?: string, within = 1e-4) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < within, `${message ?? ""} ${actual} ≈ ${expected}`);

type Formula = ScoringArgs["formula"];
const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const MODEL: Formula = {
  ...MATCH_FORMULA,
  startingPoint: -10,
  weights: {
    roleMatch: 12,
    resumeFitVsYourAverage: 0.5,
    titleMatch: 3,
    notYourLevel: -1.5,
  },
  minYours: 10,
};
// The score rises with the summary alone: one 0.95 near the role has an evidence total of 95 - 91.5 = 3.5, a score of 100.
const BY_TITLE = (over: Partial<Formula> = {}): Formula => ({
  ...MATCH_FORMULA,
  startingPoint: -91.5,
  weights: { ...zero, roleMatch: 100 },
  ...over,
});

// Each role with a summary of its own (embedded in role_summaries by each test).
const roleOf = (role: string): Role => ({ title: role, summary: `Role: ${role}.` });

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
const other = randomUUID();
const ids = new Map<string, string>(); // job name to id
const names = new Map<string, string>(); // id to job name
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
const db = { query: async (text: string, values: unknown[]) => q(text, values) as never };

interface Facts {
  level?: string;
  stage?: string;
  leads?: string;
  city?: string;
  state?: string;
  workMode?: string;
  company?: string;
  title?: string;
  cleanTitle?: string;
}
// A job with this summary and ad (similarities as vec makes them) and facts.
async function job(name: string, summary: Record<number, number> | null, ad: Record<number, number> | null, facts: Facts = {}) {
  const id = randomUUID();
  ids.set(name, id);
  names.set(id, name);
  await q(
    `insert into jobs (id, summary_embedding, content_embedding, raw_data, city, state, work_mode, company_id, title)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      summary && vec(summary, 128),
      ad && vec(ad),
      { facts: { level: facts.level, stage: facts.stage, leads: facts.leads }, clean_title: facts.cleanTitle },
      facts.city ?? null,
      facts.state ?? null,
      facts.workMode ?? null,
      facts.company ?? null,
      facts.title ?? null,
    ],
  );
}
const args = (roles: (string | Role)[], over: Partial<ScoringArgs> = {}): ScoringArgs => ({
  userId: user,
  roles: roles.map((role) => (typeof role === "string" ? roleOf(role) : role)),
  useProfile: true,
  grade: 0,
  stage: "graduated",
  formula: MODEL,
  ...over,
});
const features = async (roles: (string | Role)[], over: Partial<ScoringArgs> = {}) =>
  new Map((await loadFeatures(db, args(roles, over))).map((j) => [names.get(j.job_id)!, j]));
const score = (roles: (string | Role)[], over: Partial<ScoringArgs> = {}) => scoreAndSave(db, args(roles, over));
const matches = async (userId = user) =>
  new Map(
    (await q("select job_id, match_score, applied_at from job_matches where user_id = $1", [userId])).rows.map((row) => [
      names.get(row.job_id)!,
      row as { match_score: number; applied_at: Date | null },
    ]),
  );

// a: the user's best summary; b: near both roles, nurse the nearer, with their best ad; c: a weak summary and ad; d: no ad.
async function fourJobs() {
  await job("a", title({ nurse: 0.95 }), { [USER_PROFILE]: 0.5, [OTHER_PROFILE]: 0.1 });
  await job("b", title({ nurse: 0.9, midwife: 0.85 }), { [USER_PROFILE]: 0.7, [OTHER_PROFILE]: 0.1 });
  await job("c", title({ nurse: 0.4 }), { [USER_PROFILE]: 0.3, [OTHER_PROFILE]: 0.1 });
  await job("d", title({ nurse: 0.8 }), null);
}

// n jobs whose summaries step down from 0.95 near "nurse" by 0.001: under BY_TITLE the first 50 or so score 30 or more.
async function steppedJobs(n: number) {
  for (let i = 0; i < n; i++) await job(`t${String(i).padStart(3, "0")}`, title({ nurse: 0.95 - i / 1000 }), null);
}
const yoursOrder = async () =>
  [...(await matches())]
    .filter(([, m]) => m.applied_at === null)
    .sort(([, a], [, b]) => b.match_score - a.match_score)
    .map(([n, m]) => [n, m.match_score] as const);

// Each job's level gap for a user at this grade.
async function levelGaps(grade: number) {
  return Object.fromEntries([...(await features(["nurse"], { grade }))].map(([n, j]) => [n, j.level_gap]));
}

// Each job's notYourLevel feature for a user at this grade.
async function notYourLevelFlags(grade: number) {
  return Object.fromEntries([...(await features(["nurse"], { grade }))].map(([n, j]) => [n, featuresOf(j).notYourLevel]));
}

// Each job's not_your_level for a user at this stage and grade.
async function stageFlags(stage: ScoringArgs["stage"], grade = 0) {
  return Object.fromEntries([...(await features(["nurse"], { stage, grade }))].map(([n, j]) => [n, Number(j.not_your_level)]));
}

// A student's jobs at this stage, under the model in use.
function scored(stage: ScoringArgs["stage"]) {
  return features(["nurse"], { stage, formula: MATCH_FORMULA });
}

function evidenceOf(jobs: Map<string, ScoredJob>, name: string) {
  return jobs.get(name)!.evidence;
}

function scoreOf(jobs: Map<string, ScoredJob>, name: string) {
  return matchScore(evidenceOf(jobs, name));
}

// Every job's score, for an assertion's message.
function allScores(jobs: Map<string, ScoredJob>) {
  return JSON.stringify(Object.fromEntries([...jobs].map(([n, j]) => [n, matchScore(j.evidence)])));
}

// Each job's title match to the nearest of these roles' titles, to two places.
async function titleMatches(roles: string[]) {
  return Object.fromEntries([...(await features(roles))].map(([n, j]) => [n, Math.round(j.title_match * 100) / 100]));
}

// How many of the user's matches are in Yours.
async function yoursSize() {
  return [...(await matches())].filter(([, m]) => m.applied_at === null).length;
}

// Runs the scoring SQL against temporary tables of the same names, which the session reads before the real ones, so the
// database's own jobs and matches don't count. Each test fills them; nothing is kept.
describe("scoring SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table jobs (id uuid primary key, summary_embedding halfvec(128), content_embedding vector(768),
             raw_data jsonb, city text, state text, work_mode text, company_id uuid, title text)
             on commit drop`);
    await q("create temporary table title_embeddings (title text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table role_summaries (summary text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table profiles (id uuid primary key, profile_embedding vector(768)) on commit drop");
    await q(`create temporary table job_matches (user_id uuid, job_id uuid, match_score smallint,
             applied_at timestamptz, best_pos smallint, seen_count smallint not null default 0, feedback_at timestamptz, primary key (user_id, job_id)) on commit drop`);
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  beforeEach(async () => {
    await q("truncate jobs, role_summaries, title_embeddings, profiles, job_matches");
    ids.clear();
    names.clear();
    await q("insert into profiles values ($1, $2), ($3, $4)", [user, vec({ [USER_PROFILE]: 1 }), other, vec({ [OTHER_PROFILE]: 1 })]);
    // "Role: midwife." is 0.6 nurse and 0.8 the next axis; an intern nurse's summary is a nurse's.
    await q(
      "insert into role_summaries values ('Role: nurse.', $1), ('Role: midwife.', $2), ('Role: astronaut.', $3), ('Role: nurse intern.', $1)",
      [vec({ [NURSE]: 1 }, 128), vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, 128), vec({ [ASTRONAUT]: 1 }, 128)],
    );
  });

  it("gives each job its nearest role's similarity and its ad's z-score", async () => {
    await fourJobs();
    const stats = await score(["nurse", "midwife"]);
    const sd = Math.sqrt((0 ** 2 + 0.2 ** 2 + 0.2 ** 2) / 3); // the population sd of 0.5, 0.7 and 0.3
    assert.equal(stats.ads, 3);
    close(stats.resumeMean, 0.5, "mean");
    close(stats.resumeSd, sd, "sd");
    // Summaries are halfvecs: their similarities are good to about three places.
    close(stats.best[0], 0.95, "nurse's best", 1e-3);
    close(stats.best[1], 0.85, "midwife's best", 1e-3);
    const jobs = await features(["nurse", "midwife"]);
    const expect = { a: [0.95, 0], b: [0.9, 0.2 / sd], c: [0.4, -0.2 / sd], d: [0.8, 0] };
    for (const [name, [match, z]] of Object.entries(expect)) {
      const j = jobs.get(name)!;
      close(j.role_match, match!, `${name} role_match`, 1e-3);
      close(j.resume_fit_vs_your_average, z!, `${name} resume_fit_vs_your_average`);
    }
  });

  it("works out the evidence and chance as the model does from the features, and the score as matchScore does from the evidence", async () => {
    await fourJobs();
    await job("senior", title({ nurse: 0.93 }), { [USER_PROFILE]: 0.6 }, { level: "senior" });
    await job("graduate", title({ nurse: 0.85 }), { [USER_PROFILE]: 0.4 }, { level: "entry", stage: "graduate" });
    for (const grade of [0, 2]) {
      const over = { grade };
      const jobs = await features(["nurse", "midwife"], over);
      assert.equal(jobs.size, 6);
      for (const [name, j] of jobs) {
        close(j.evidence, evidenceTotal(MODEL, featuresOf(j)), `${name} evidence at ${grade}`, 1e-9);
        close(j.chance, 1 / (1 + Math.exp(-evidenceTotal(MODEL, featuresOf(j)))), `${name} at ${grade}`, 1e-12);
      }
      await score(["nurse", "midwife"], { ...over, formula: { ...MODEL, minYours: 6 } });
      for (const [name, saved] of await matches())
        assert.equal(saved.match_score, matchScore(jobs.get(name)!.evidence), `${name} score at ${grade}`);
    }
  });

  it("counts a job's grades above the user's from its level, stage and leads, -1 below it, null when it states no level", async () => {
    const kinds: [string, Facts][] = [
      ["internship", { level: "entry", stage: "internship" }],
      ["graduate", { level: "entry", stage: "graduate" }],
      ["entry", { level: "entry" }],
      ["mid", { level: "mid" }],
      ["senior", { level: "senior" }],
      ["lead", { level: "senior", leads: "lead" }],
      ["exec", { level: "senior", leads: "exec" }],
      ["none", {}],
    ];
    for (const [name, facts] of kinds) await job(name, title({ nurse: 0.9 }), null, facts);
    const none = null;
    assert.deepEqual(await levelGaps(0), { internship: 0, graduate: 0, entry: 0, mid: 2, senior: 3, lead: 4, exec: 5, none });
    // junior: an entry job takes them in, an internship or graduate program is below them
    assert.deepEqual(await levelGaps(1), { internship: -1, graduate: -1, entry: 0, mid: 1, senior: 2, lead: 3, exec: 4, none });
    // below them by how far: an executive is two above a senior job, five above an internship
    assert.deepEqual(await levelGaps(2), { internship: -2, graduate: -2, entry: -1, mid: 0, senior: 1, lead: 2, exec: 3, none });
    assert.deepEqual(await levelGaps(5), { internship: -5, graduate: -5, entry: -4, mid: -3, senior: -2, lead: -1, exec: 0, none });
    // notYourLevel: two or more grades above or below the user (an internship after study too)
    assert.deepEqual(await notYourLevelFlags(1), {
      internship: 1,
      graduate: 0,
      entry: 0,
      mid: 0,
      senior: 1,
      lead: 1,
      exec: 1,
      none: 0,
    });
    assert.deepEqual(await notYourLevelFlags(3), {
      internship: 1,
      graduate: 1,
      entry: 1,
      mid: 0,
      senior: 0,
      lead: 0,
      exec: 1,
      none: 0,
    });
  });

  it("marks as not their level a plain job (neither an internship nor a graduate program) for a student, an internship after study, and a graduate program for a student more than a year from finishing or anyone mid-level or above", async () => {
    await job("internship", title({ nurse: 0.9 }), null, { level: "entry", stage: "internship" });
    await job("graduate", title({ nurse: 0.9 }), null, { level: "entry", stage: "graduate" });
    await job("plain", title({ nurse: 0.9 }), null, { level: "entry" });
    assert.deepEqual(await stageFlags("early"), { internship: 0, graduate: 1, plain: 1 });
    assert.deepEqual(await stageFlags("final"), { internship: 0, graduate: 0, plain: 1 });
    assert.deepEqual(await stageFlags("graduated"), { internship: 1, graduate: 0, plain: 0 });
    assert.deepEqual(await stageFlags("graduated", 1), { internship: 1, graduate: 0, plain: 0 });
    assert.deepEqual(await stageFlags("graduated", 2), { internship: 1, graduate: 1, plain: 0 });
  });

  it("with the model in use, ranks a student's jobs of equal fit by their stage, and a job in their role, even not at their level, above any other", async () => {
    await q("insert into title_embeddings values ('nurse', $1), ('astronaut', $2)", [
      vec({ [NURSE]: 1 }, 128),
      vec({ [ASTRONAUT]: 1 }, 128),
    ]);
    const inRole = { level: "entry", cleanTitle: "nurse" };
    await job("internship", title({ nurse: 1 }), { [USER_PROFILE]: 0.5 }, { ...inRole, stage: "internship" });
    await job("graduate", title({ nurse: 1 }), { [USER_PROFILE]: 0.5 }, { ...inRole, stage: "graduate" });
    await job("plain", title({ nurse: 1 }), { [USER_PROFILE]: 0.5 }, inRole);
    await job("mid", title({ nurse: 1 }), { [USER_PROFILE]: 0.5 }, { ...inRole, level: "mid" });
    await job(
      "other internship",
      title({ astronaut: 1 }),
      { [USER_PROFILE]: 0.5 },
      { level: "entry", stage: "internship", cleanTitle: "astronaut" },
    );
    for (let i = 0; i < 4; i++) await job(`ad ${i}`, null, { [USER_PROFILE]: 0.1 * i });
    const { weights } = MATCH_FORMULA;
    const early = await scored("early");
    assert.ok(
      scoreOf(early, "internship") > scoreOf(early, "graduate") && scoreOf(early, "graduate") === scoreOf(early, "plain"),
      allScores(early),
    );
    assert.ok(scoreOf(early, "mid") > scoreOf(early, "other internship"), allScores(early));
    close(evidenceOf(early, "internship") - evidenceOf(early, "graduate"), -weights.notYourLevel);
    const final = await scored("final");
    assert.ok(
      scoreOf(final, "internship") === scoreOf(final, "graduate") && scoreOf(final, "graduate") > scoreOf(final, "plain"),
      allScores(final),
    );
    const graduated = await scored("graduated");
    assert.ok(
      scoreOf(graduated, "graduate") === scoreOf(graduated, "plain") && scoreOf(graduated, "plain") > scoreOf(graduated, "internship"),
      allScores(graduated),
    );
  });

  it("gives each job its title's similarity to the nearest role's title, 0 when either isn't embedded", async () => {
    await q("insert into title_embeddings values ('nurse', $1), ('registered nurse', $2), ('midwife', $3), ('chef', $4)", [
      vec({ [NURSE]: 1 }, 128),
      vec({ [NURSE]: 0.9 }, 128),
      vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, 128),
      vec({ [ASTRONAUT]: 1 }, 128),
    ]);
    await job("registered", title({ nurse: 0.5 }), null, { cleanTitle: "registered nurse" });
    await job("midwife", title({ nurse: 0.5 }), null, { cleanTitle: "midwife" });
    await job("unembedded", title({ nurse: 0.5 }), null, { cleanTitle: "ward clerk" });
    await job("untitled", title({ nurse: 0.5 }), null);
    assert.deepEqual(await titleMatches(["nurse", "midwife"]), { registered: 0.9, midwife: 1, unembedded: 0, untitled: 0 });
    assert.deepEqual(await titleMatches(["chef"]), { registered: 0, midwife: 0, unembedded: 0, untitled: 0 });
    assert.deepEqual(await titleMatches(["barista"]), { registered: 0, midwife: 0, unembedded: 0, untitled: 0 });
  });

  it("keeps the evidence total's order in the scores: the score curve changes no job's place", async () => {
    await steppedJobs(60);
    const jobs = [...(await features(["nurse"], { formula: BY_TITLE() })).values()].sort((a, b) => b.evidence - a.evidence);
    const scores = jobs.map((j) => matchScore(j.evidence));
    assert.ok(scores.every((score, i) => i === 0 || score <= scores[i - 1]!));
  });

  it("keeps every job scoring the cutoff or more when more than 250 do, and saves exactly those", async () => {
    await steppedJobs(300);
    const stats = await score(["nurse"], { formula: BY_TITLE({ startingPoint: -60 }) });
    assert.equal(stats.overCutoff, 300);
    assert.equal(stats.yours, 300);
    assert.equal((await matches()).size, 300);
  });

  it("tops a niche profile's Yours up to exactly 250, the jobs under the cutoff last", async () => {
    await steppedJobs(300);
    const stats = await score(["nurse"], { formula: BY_TITLE() });
    const order = await yoursOrder();
    assert.equal(stats.yours, 250);
    assert.equal(order.length, 250);
    const over = order.filter(([, s]) => s >= 30).length;
    assert.equal(stats.overCutoff, over);
    assert.ok(over > 0 && over < 250, `${over} at the cutoff or more`);
    assert.ok(
      order.slice(over).every(([, s]) => s < 30),
      "the jobs under the cutoff come last",
    );
    const byName = [...order].sort(([a], [b]) => (a < b ? -1 : 1));
    assert.equal(byName.at(-1)![0], "t249", "the 250 best summaries");
    assert.ok(
      byName.every(([, s], i) => i === 0 || s <= byName[i - 1]![1]),
      "the better a job's summary, the higher (or equal) its score",
    );
  });

  it("saves only what changed, deletes what fell off Yours, and keeps applied jobs and other users' matches", async () => {
    await steppedJobs(40);
    await q("insert into job_matches (user_id, job_id, match_score, applied_at) values ($1, $2, 50, now()), ($3, $4, 70, null)", [
      user,
      ids.get("t000"),
      other,
      ids.get("t039"),
    ]);
    const formula = BY_TITLE({ minYours: 20, cutoff: 101 });
    const first = await score(["nurse"], { formula });
    assert.deepEqual([first.yours, first.applied, first.saved, first.removed], [20, 1, 21, 0]);
    const again = await score(["nurse"], { formula });
    assert.deepEqual([again.saved, again.removed], [0, 0], "nothing changed, nothing written");
    const fewer = await score(["nurse"], { formula: { ...formula, minYours: 10 } });
    assert.deepEqual([fewer.yours, fewer.saved, fewer.removed], [10, 0, 10]);
    const mine = await matches();
    assert.equal(mine.size, 11);
    assert.notEqual(mine.get("t000")!.applied_at, null, "the applied job stays, graded");
    assert.ok(!mine.has("t001") || mine.get("t001")!.applied_at === null);
    assert.equal((await matches(other)).size, 1, "another user's match is untouched");
  });

  it("keeps a match that holds feedback once it falls off Yours, without its score, and scores it again when it's back", async () => {
    await steppedJobs(20);
    const formula = BY_TITLE({ minYours: 10, cutoff: 101 });
    await score(["nurse"], { formula });
    await q("update job_matches set seen_count = 2, best_pos = 10, feedback_at = now() where user_id = $1 and job_id = $2", [
      user,
      ids.get("t009"),
    ]);
    const fewer = await score(["nurse"], { formula: { ...formula, minYours: 5 } });
    assert.equal(fewer.removed, 5);
    const seen = (await q("select match_score, seen_count from job_matches where user_id = $1 and job_id = $2", [user, ids.get("t009")]))
      .rows[0];
    assert.deepEqual(seen, { match_score: null, seen_count: 2 });
    assert.equal((await matches()).size, 6, "five in Yours, and the one kept for its feedback");
    await score(["nurse"], { formula });
    assert.notEqual((await matches()).get("t009")!.match_score, null);
  });

  it("keeps Yours at its size after an Apply, an Undo and a Move back, once the top-up run scores again", async () => {
    await steppedJobs(30);
    const formula = BY_TITLE({ minYours: 20, cutoff: 101 }); // nothing reaches the cutoff: Yours is exactly 20
    await score(["nurse"], { formula });
    assert.equal(await yoursSize(), 20);
    // Apply: the job leaves Yours (19 left) until the top-up run brings the next best in.
    await q("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [user, ids.get("t000")]);
    assert.equal(await yoursSize(), 19);
    await score(["nurse"], { formula });
    assert.equal(await yoursSize(), 20);
    // Undo (or Move back): it rejoins Yours (21) until the run trims the last one off.
    await q("update job_matches set applied_at = null where user_id = $1 and job_id = $2", [user, ids.get("t000")]);
    assert.equal(await yoursSize(), 21);
    await score(["nurse"], { formula });
    assert.equal(await yoursSize(), 20);
  });

  it("gives a job the user applied to no place in Yours, however good, nor counts it at the cutoff", async () => {
    await steppedJobs(8);
    await q("insert into job_matches (user_id, job_id, applied_at) values ($1, $2, now())", [user, ids.get("t000")]);
    const stats = await score(["nurse"], { formula: BY_TITLE({ startingPoint: -80, minYours: 2 }) });
    assert.equal(stats.overCutoff, 7);
    assert.equal(stats.yours, 7);
    assert.equal(stats.applied, 1);
  });

  it("gives each job its summary's similarity to the nearest role summary, 0 for a role whose summary isn't embedded", async () => {
    await job("near", { [NURSE]: 0.9 }, null);
    await job("between", { [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, null);
    const jobs = await features(["nurse", "midwife"]);
    close(jobs.get("near")!.role_match, 0.9, "near nurse", 1e-3);
    close(jobs.get("between")!.role_match, 1, "exactly midwife", 1e-3);
    assert.equal((await features(["chef"])).get("near")!.role_match, 0);
  });

  it("without the profile's embedding, counts no ads and gives every job a resume_fit_vs_your_average of 0", async () => {
    await fourJobs();
    const stats = await score(["nurse"], { useProfile: false });
    assert.equal(stats.ads, 0);
    assert.equal(stats.resumeMean, null);
    assert.equal(stats.resumeSd, null);
    const jobs = await features(["nurse"], { useProfile: false });
    assert.ok([...jobs.values()].every((j) => j.resume_fit_vs_your_average === 0));
  });

  it("gives every ad a resume_fit_vs_your_average of 0 when the user's similarities don't vary", async () => {
    await job("one", title({ nurse: 0.9 }), { [USER_PROFILE]: 0.5 });
    await job("two", title({ nurse: 0.8 }), { [USER_PROFILE]: 0.5 });
    assert.equal((await score(["nurse"])).resumeSd, 0);
    assert.ok([...(await features(["nurse"])).values()].every((j) => j.resume_fit_vs_your_average === 0));
  });

  it("with no roles, gives every job a role_match of 0", async () => {
    await fourJobs();
    const jobs: ScoredJob[] = [...(await features([])).values()];
    assert.equal(jobs.length, 4);
    assert.ok(jobs.every((j) => j.role_match === 0));
    assert.deepEqual((await score([])).best, []);
  });

  it("gives a role with no embedding no best, matching jobs by the others", async () => {
    await fourJobs();
    assert.deepEqual(
      (await score(["nurse", "chef"])).best.map((b) => b !== null),
      [true, false],
    );
    close((await features(["nurse", "chef"])).get("a")!.role_match, 0.95);
  });

  it("leaves out a job with no summary embedding, its ad not counting in the user's mean", async () => {
    await fourJobs();
    await job("unsummarised", null, { [USER_PROFILE]: 0.99 });
    assert.ok(!(await features(["nurse"])).has("unsummarised"));
    const stats = await score(["nurse"]);
    assert.equal(stats.ads, 3);
    close(stats.resumeMean, 0.5);
  });

  it("saves the best 30 of Yours first, best first, then the rest in batches, each told once it's saved", async () => {
    await steppedJobs(300);
    await q("insert into job_matches (user_id, job_id, match_score, applied_at) values ($1, $2, 50, now())", [user, ids.get("t299")]);
    const told: SavingProgress[] = [];
    const saved: number[] = [];
    const tracking = {
      query: async (text: string, values: unknown[]) => {
        const result = await q(text, values);
        if (text.startsWith("insert into job_matches")) saved.push((values[1] as string[]).length);
        return result as never;
      },
    };
    const stats = await scoreAndSave(tracking, args(["nurse"], { formula: BY_TITLE() }), {
      onSaved: (progress) => void told.push(structuredClone(progress)),
      concurrency: 3,
    });
    assert.deepEqual(saved, [30, 100, 100, 21], "30 first, then the other 220 of Yours and the applied job in batches of 100");
    assert.deepEqual(
      told.map((t) => [t.saved.length, t.found, t.scored]),
      [
        [30, 30, 300],
        [100, 130, 300],
        [100, 230, 300],
        [21, 251, 300],
      ],
    );
    const first = told[0]!.saved;
    assert.ok(first.every((k) => k.inYours));
    assert.deepEqual(
      first.map((k) => k.id),
      [...first].sort((a, b) => b.score - a.score || (a.id < b.id ? 1 : -1)).map((k) => k.id),
      "best score first, then job id as the list orders a run's matches",
    );
    const all = told.flatMap((t) => t.saved);
    assert.equal(new Set(all.map((k) => k.id)).size, 251);
    assert.ok(
      Math.min(...first.map((k) => k.score)) >=
        Math.max(
          ...all
            .slice(30)
            .filter((k) => k.inYours)
            .map((k) => k.score),
        ),
    );
    assert.deepEqual(all.at(-1)!, { id: ids.get("t299"), score: all.at(-1)!.score, inYours: false });
    assert.equal(stats.yours, 250);
    assert.equal(stats.applied, 1);
    assert.equal(stats.saved, 251, "every batch's rows counted, the batches saved at once");
    const rows = await matches();
    assert.equal(rows.size, 251);
  });

  it("stops saving after a failed statement and fails the run", async () => {
    await steppedJobs(300);
    let inserts = 0;
    const failing = {
      query: async (text: string, values: unknown[]) => {
        if (text.startsWith("insert into job_matches") && ++inserts === 2) throw new Error("connection lost");
        return (await q(text, values)) as never;
      },
    };
    await assert.rejects(scoreAndSave(failing, args(["nurse"], { formula: BY_TITLE() }), { concurrency: 1 }), /connection lost/);
    assert.equal(inserts, 2, "no batch starts after the failure");
  });

  it("gives a chance of 0 or 1, not an error, however large the evidence total", async () => {
    await fourJobs();
    const huge = await features(["nurse"], { formula: { ...MODEL, startingPoint: 1e6 } });
    assert.ok([...huge.values()].every((j) => j.chance > 0.999999));
    const tiny = await features(["nurse"], { formula: { ...MODEL, startingPoint: -1e6 } });
    assert.ok([...tiny.values()].every((j) => j.chance < 1e-6));
  });
});

describe("inParallel", () => {
  it("runs the tasks in order, at most limit at once", async () => {
    let running = 0;
    let most = 0;
    const started: number[] = [];
    const tasks = Array.from({ length: 7 }, (_, i) => async () => {
      started.push(i);
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
    });
    await inParallel(tasks, 3);
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(most, 3);
  });

  it("starts nothing after a failure and throws it once the running ones end", async () => {
    const ended: number[] = [];
    const tasks = Array.from({ length: 6 }, (_, i) => async () => {
      await new Promise((resolve) => setTimeout(resolve, i === 1 ? 1 : 10));
      if (i === 1) throw new Error("task 1 failed");
      ended.push(i);
    });
    await assert.rejects(inParallel(tasks, 2), /task 1 failed/);
    assert.deepEqual(ended.sort(), [0], "task 0 ran to its end; nothing after task 1 started");
  });
});

describe("scoreChanged", () => {
  it("saves and tells the changed matches in batches of 100, so each event fits a notification", async () => {
    const kept = Array.from({ length: 250 }, () => [randomUUID(), 90, true]);
    const saved: number[] = [];
    const db = {
      queryAll: async () => ({ rows: [{ at: new Date(), scored: 400, kept }] }) as never,
      query: async (_text: string, values: unknown[]) => {
        saved.push((values[1] as string[]).length);
        return { rows: [], rowCount: (values[1] as string[]).length } as never;
      },
    };
    const told: [number, number][] = [];
    const stats = await scoreChanged(
      db,
      { userId: randomUUID(), roles: [roleOf("nurse")], useProfile: true, grade: 0, stage: "graduated", formula: MODEL },
      { key: "k", at: new Date().toISOString(), resumeMean: null, resumeSd: null },
      { onSaved: (progress) => void told.push([progress.saved.length, progress.found]) },
    );
    assert.deepEqual(saved, [100, 100, 50]);
    assert.deepEqual(told, [
      [100, 100],
      [100, 200],
      [50, 250],
    ]);
    assert.equal(stats.saved, 250);
  });
});
