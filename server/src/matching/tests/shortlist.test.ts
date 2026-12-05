import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { MATCH_FORMULA, FEATURES, matchScore, chanceOfGoodMatch, type Feature } from "../matchFormula.js";
import {
  featuresOf,
  inParallel,
  loadFeatures,
  scoreAndSave,
  type Role,
  type SavingProgress,
  type ScoredJob,
  type ScoringArgs,
} from "../shortlist.js";
import { homeOf } from "../../jobs/location/nearby.js";
import { titleField, titleWords, type Field } from "../signals.js";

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

const close = (actual: number | null | undefined, expected: number, message?: string, within = 1e-4) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < within, `${message ?? ""} ${actual} ≈ ${expected}`);

type Formula = ScoringArgs["formula"];
const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const MODEL: Formula = {
  ...MATCH_FORMULA,
  startingPoint: -10,
  weights: {
    roleMatch: 12,
    roleMatchGap: 2,
    resumeFitVsYourAverage: 0.5,
    hasAd: -0.5,
    levelBelow: -0.3,
    levelFits: 0.2,
    levelOneAbove: -0.4,
    levelTwoAbove: -1.5,
    levelThreeAbove: -1,
    titleWordOverlap: 0.8,
    fieldMatch: 0.3,
    stagePreferred: 0.7,
    stageOther: -2,
    internshipAfterStudy: -1.2,
    studentPlainRole: -0.9,
    levelUnknown: -0.2,
    nearYou: 0.6,
    inYourState: 0.4,
    placeUnknown: -0.3,
    levelTwoBelow: -0.5,
    levelUnknownForBeginner: -0.4,
  },
  minYours: 10,
};
// The chance rises with the title alone: a title 0.95 near the role has an evidence total of 95 - 91.5 = 3.5, about 97.
const BY_TITLE = (over: Partial<Formula> = {}): Formula => ({
  ...MATCH_FORMULA,
  startingPoint: -91.5,
  weights: { ...zero, roleMatch: 100 },
  ...over,
});

// Each role as scoringRoles would give it for these tests: its own words, the field the table below gives it, a summary
// of its own (embedded in role_summaries by each test), and its own title shown on its matches.
const FIELD: Record<string, Field> = { nurse: "health", midwife: "health", astronaut: "engineering", chef: "hospitality" };
const roleOf = (role: string, shown: Partial<Role["shown"]> = {}): Role => ({
  title: role,
  signals: { words: role.split(" ").filter(Boolean), field: FIELD[role] ?? "other", summary: `Role: ${role}.` },
  shown: { internship: role, other: role, ...shown },
});

// Runs the scoring SQL against temporary tables of the same names, which the session reads before the real ones, so the
// database's own jobs and matches don't count. Each test fills them; nothing is kept.
describe("scoring SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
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
    credentials?: string[];
    graduation?: object;
    city?: string;
    state?: string;
    workMode?: string;
  }
  // A job with this summary and ad (similarities as vec makes them), facts, and title signals: its title's words and
  // field (by default neither).
  async function job(
    name: string,
    summary: Record<number, number> | null,
    ad: Record<number, number> | null,
    facts: Facts = {},
    { words = null, field = null }: { words?: string[] | null; field?: string | null } = {},
  ) {
    const id = randomUUID();
    ids.set(name, id);
    names.set(id, name);
    await q(
      `insert into jobs (id, summary_embedding, content_embedding, title_words, title_field, level, stage, leads, credentials,
                         graduation, city, state, work_mode)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        summary && vec(summary, 128),
        ad && vec(ad),
        words,
        field,
        facts.level ?? null,
        facts.stage ?? null,
        facts.leads ?? null,
        facts.credentials ?? null,
        facts.graduation ?? null,
        facts.city ?? null,
        facts.state ?? null,
        facts.workMode ?? null,
      ],
    );
  }
  const args = (roles: (string | Role)[], over: Partial<ScoringArgs> = {}): ScoringArgs => ({
    userId: user,
    roles: roles.map((role) => (typeof role === "string" ? roleOf(role) : role)),
    useProfile: true,
    grade: 0,
    stage: "graduated",
    missingCredentials: [],
    graduationYear: null,
    thisYear: 2026,
    home: null,
    formula: MODEL,
    ...over,
  });
  const features = async (roles: (string | Role)[], over: Partial<ScoringArgs> = {}) =>
    new Map((await loadFeatures(db, args(roles, over))).map((j) => [names.get(j.job_id)!, j]));
  const score = (roles: (string | Role)[], over: Partial<ScoringArgs> = {}) => scoreAndSave(db, args(roles, over));
  const matches = async (userId = user) =>
    new Map(
      (await q("select job_id, match_score, matched_title, applied_at, scored_at from job_matches where user_id = $1", [userId])).rows.map(
        (row) => [names.get(row.job_id)!, row as { match_score: number; matched_title: string | null; applied_at: Date | null }],
      ),
    );

  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table jobs (id uuid primary key, summary_embedding halfvec(128), content_embedding vector(768),
             title_words text[], title_field text, level text, stage text, leads text, credentials text[], graduation jsonb,
             city text, state text, work_mode text)
             on commit drop`);
    await q("create temporary table role_summaries (summary text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table profiles (id uuid primary key, profile_embedding vector(768)) on commit drop");
    await q(`create temporary table job_matches (user_id uuid, job_id uuid, match_score smallint, matched_title text,
             scored_at timestamptz, applied_at timestamptz, primary key (user_id, job_id)) on commit drop`);
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  beforeEach(async () => {
    await q("truncate jobs, role_summaries, profiles, job_matches");
    ids.clear();
    names.clear();
    await q("insert into profiles values ($1, $2), ($3, $4)", [user, vec({ [USER_PROFILE]: 1 }), other, vec({ [OTHER_PROFILE]: 1 })]);
    // "Role: midwife." is 0.6 nurse and 0.8 the next axis; an intern nurse's summary is a nurse's.
    await q(
      "insert into role_summaries values ('Role: nurse.', $1), ('Role: midwife.', $2), ('Role: astronaut.', $3), ('Role: nurse intern.', $1)",
      [vec({ [NURSE]: 1 }, 128), vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, 128), vec({ [ASTRONAUT]: 1 }, 128)],
    );
  });

  // a: the user's best summary; b: near both roles, nurse the nearer, with their best ad; c: a weak summary and ad; d: no ad.
  async function fourJobs() {
    await job("a", title({ nurse: 0.95 }), { [USER_PROFILE]: 0.5, [OTHER_PROFILE]: 0.1 });
    await job("b", title({ nurse: 0.9, midwife: 0.85 }), { [USER_PROFILE]: 0.7, [OTHER_PROFILE]: 0.1 });
    await job("c", title({ nurse: 0.4 }), { [USER_PROFILE]: 0.3, [OTHER_PROFILE]: 0.1 });
    await job("d", title({ nurse: 0.8 }), null);
  }

  it("gives each job its nearest role's similarity, the gap to the user's best, its ad's z-score and whether it has an ad", async () => {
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
    const expect = { a: [0.95, 0, 0, true], b: [0.9, -0.05, 0.2 / sd, true], c: [0.4, -0.55, -0.2 / sd, true], d: [0.8, -0.15, 0, false] };
    for (const [name, [match, gap, z, ad]] of Object.entries(expect)) {
      const j = jobs.get(name)!;
      close(j.role_match, match as number, `${name} role_match`, 1e-3);
      close(j.role_match_gap, gap as number, `${name} role_match_gap`, 1e-3);
      close(j.resume_fit_vs_your_average, z as number, `${name} resume_fit_vs_your_average`);
      assert.equal(j.has_ad, ad, `${name} has_ad`);
    }
  });

  it("works out the chance as the model does from the features, and the score as matchScore does from the chance and the cap", async () => {
    await fourJobs();
    await job("senior", title({ nurse: 0.93 }), { [USER_PROFILE]: 0.6 }, { level: "senior", credentials: ["ahpra"] });
    await job("graduate", title({ nurse: 0.85 }), { [USER_PROFILE]: 0.4 }, { level: "entry", stage: "graduate" });
    for (const grade of [0, 2]) {
      const over = { grade, missingCredentials: ["ahpra"] };
      const jobs = await features(["nurse", "midwife"], over);
      assert.equal(jobs.size, 6);
      for (const [name, j] of jobs) close(j.chance, chanceOfGoodMatch(MODEL, featuresOf(j)), `${name} at ${grade}`, 1e-12);
      await score(["nurse", "midwife"], { ...over, formula: { ...MODEL, minYours: 6 } });
      for (const [name, saved] of await matches())
        assert.equal(saved.match_score, matchScore(jobs.get(name)!.chance, jobs.get(name)!.cap), `${name} score at ${grade}`);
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
    const gaps = async (grade: number) => Object.fromEntries([...(await features(["nurse"], { grade }))].map(([n, j]) => [n, j.level_gap]));
    const none = null;
    assert.deepEqual(await gaps(0), { internship: 0, graduate: 0, entry: 0, mid: 2, senior: 3, lead: 4, exec: 5, none });
    // junior: an entry job takes them in, an internship or graduate program is below them
    assert.deepEqual(await gaps(1), { internship: -1, graduate: -1, entry: 0, mid: 1, senior: 2, lead: 3, exec: 4, none });
    // below them by how far: an executive is two above a senior job, five above an internship
    assert.deepEqual(await gaps(2), { internship: -2, graduate: -2, entry: -1, mid: 0, senior: 1, lead: 2, exec: 3, none });
    assert.deepEqual(await gaps(5), { internship: -5, graduate: -5, entry: -4, mid: -3, senior: -2, lead: -1, exec: 0, none });
    const flags = async (grade: number) =>
      Object.fromEntries(
        [...(await features(["nurse"], { grade }))].map(([n, j]) => [
          n,
          `${featuresOf(j).levelTwoBelow}${featuresOf(j).levelUnknownForBeginner}`,
        ]),
      );
    // levelUnknownForBeginner: a job stating no level, for a student, graduate or junior only
    assert.deepEqual(await flags(1), {
      internship: "00",
      graduate: "00",
      entry: "00",
      mid: "00",
      senior: "00",
      lead: "00",
      exec: "00",
      none: "01",
    });
    assert.deepEqual(await flags(5), {
      internship: "10",
      graduate: "10",
      entry: "10",
      mid: "10",
      senior: "10",
      lead: "00",
      exec: "00",
      none: "00",
    });
  });

  it("prefers internships for an early student, graduate programs for a final-year one, and neither after study", async () => {
    const nursing = { words: ["nurse"], field: "health" };
    await job("internship", title({ nurse: 0.9 }), null, { level: "entry", stage: "internship" }, nursing);
    await job("graduate", title({ nurse: 0.9 }), null, { level: "entry", stage: "graduate" }, nursing);
    await job("plain", title({ nurse: 0.9 }), null, { level: "entry" }, nursing);
    const flags = async (stage: ScoringArgs["stage"]) =>
      Object.fromEntries(
        [...(await features(["nurse"], { stage }))].map(([n, j]) => [
          n,
          [j.stage_preferred, j.stage_other, j.internship_after_study, j.student_plain_role].map(Number).join(""),
        ]),
      );
    // The fourth flag, studentPlainRole: a student shown a job that's neither an internship nor a graduate program.
    assert.deepEqual(await flags("early"), { internship: "1000", graduate: "0100", plain: "0001" });
    assert.deepEqual(await flags("final"), { internship: "0100", graduate: "1000", plain: "0001" });
    assert.deepEqual(await flags("graduated"), { internship: "0010", graduate: "0000", plain: "0000" });
  });

  it("prefers only a student's in-field programs: their roles' field and a core word of one of their roles", async () => {
    // A software student. Every job's summary is nearest their first role, so its field is the one compared.
    const role = (name: string, summary: string): Role => ({
      title: name,
      signals: { words: titleWords(name), field: titleField(name), summary },
      shown: { internship: name, other: name },
    });
    const roles = [role("software engineer intern", "Role: nurse."), role("backend developer", "Role: midwife.")];
    const titles = [
      "research engineer intern",
      "business analyst intern",
      "technology consulting intern",
      "software engineering intern",
      "backend engineering intern",
    ];
    for (const name of titles)
      await job(
        name,
        title({ nurse: 0.9 }),
        null,
        { level: "entry", stage: "internship" },
        { words: titleWords(name), field: titleField(name) },
      );
    const preferred = Object.fromEntries([...(await features(roles, { stage: "early" }))].map(([n, j]) => [n, j.stage_preferred]));
    assert.deepEqual(preferred, {
      "research engineer intern": false,
      "business analyst intern": false,
      "technology consulting intern": false,
      "software engineering intern": true,
      "backend engineering intern": true,
    });
  });

  it("tells a job near the user, in their state or of no stated place from one elsewhere, remote jobs counting as near", async () => {
    await job("parramatta", title({ nurse: 0.9 }), null, { city: "Parramatta", state: "New South Wales" });
    await job("newcastle", title({ nurse: 0.9 }), null, { city: "Newcastle", state: "New South Wales" });
    await job("melbourne", title({ nurse: 0.9 }), null, { city: "Melbourne", state: "Victoria" });
    await job("remote", title({ nurse: 0.9 }), null, { city: "Melbourne", state: "Victoria", workMode: "remote" });
    await job("nowhere", title({ nurse: 0.9 }), null);
    const flags = async (home: ScoringArgs["home"]) =>
      Object.fromEntries(
        [...(await features(["nurse"], { home }))].map(([n, j]) => [
          n,
          [j.near_you, j.in_your_state, j.place_unknown].map(Number).join(""),
        ]),
      );
    assert.deepEqual(await flags(homeOf({ city: "Sydney", state: "NSW", remote_only: false })), {
      parramatta: "110",
      newcastle: "010",
      melbourne: "000",
      remote: "110",
      nowhere: "001",
    });
    // Wanting remote work only, only a remote job is near; without a home, every job is.
    assert.deepEqual(await flags(homeOf({ city: "Sydney", state: "NSW", remote_only: true })), {
      parramatta: "000",
      newcastle: "000",
      melbourne: "000",
      remote: "110",
      nowhere: "000",
    });
    assert.deepEqual(await flags(null), { parramatta: "110", newcastle: "110", melbourne: "110", remote: "110", nowhere: "110" });
  });

  it("marks a job that states no level as levelUnknown", async () => {
    await job("none", title({ nurse: 0.9 }), null, {});
    await job("entry", title({ nurse: 0.9 }), null, { level: "entry" });
    const jobs = await features(["nurse"]);
    assert.equal(featuresOf(jobs.get("none")!).levelUnknown, 1);
    assert.equal(featuresOf(jobs.get("entry")!).levelUnknown, 0);
  });

  it("caps a job needing a credential the user lacks at 40, and a graduation window they're outside at 35", async () => {
    await job("licence", title({ nurse: 0.9 }), null, { credentials: ["ahpra", "police_check"] });
    await job("window", title({ nurse: 0.9 }), null, { graduation: { from: 2024, to: 2025 } });
    await job("final year", title({ nurse: 0.9 }), null, { graduation: { finalYear: true } });
    await job("recent", title({ nurse: 0.9 }), null, { graduation: { recentYears: 2 } });
    await job("both", title({ nurse: 0.9 }), null, { credentials: ["ahpra"], graduation: { penultimate: true } });
    await job("free", title({ nurse: 0.9 }), null);
    const caps = async (over: Partial<ScoringArgs>) =>
      Object.fromEntries([...(await features(["nurse"], over))].map(([n, j]) => [n, j.cap]));
    assert.deepEqual(await caps({ missingCredentials: ["ahpra"], graduationYear: 2027 }), {
      licence: 40,
      window: 35,
      "final year": 99,
      recent: 35,
      both: 40,
      free: 99,
    });
    // Held credentials and a year in each window cap nothing; a check (police) never caps; an unknown year never caps.
    assert.deepEqual(await caps({ missingCredentials: ["white_card"], graduationYear: 2025 }), {
      licence: 99,
      window: 99,
      "final year": 35,
      recent: 99,
      both: 35,
      free: 99,
    });
    assert.deepEqual(await caps({ graduationYear: null }), { licence: 99, window: 99, "final year": 99, recent: 99, both: 99, free: 99 });
  });

  it("shows the user's intern title on an internship nearest it, and the plain title on any other job", async () => {
    await job("internship", title({ nurse: 0.9 }), null, { level: "entry", stage: "internship" });
    await job("graduate", title({ nurse: 0.9 }), null, { level: "entry", stage: "graduate" });
    await job("astronaut job", title({ astronaut: 0.9 }), null);
    const shown = { internship: "Nurse Intern", other: "Nurse" };
    await score([roleOf("nurse intern", shown), roleOf("nurse", shown), roleOf("astronaut", { other: "Astronaut" })]);
    const titles = Object.fromEntries([...(await matches())].map(([n, m]) => [n, m.matched_title]));
    assert.deepEqual(titles, { internship: "Nurse Intern", graduate: "Nurse", "astronaut job": "Astronaut" });
  });

  // n jobs whose titles step down from 0.95 near "nurse" by 0.001: under BY_TITLE the first 31 score 30 or more.
  async function steppedJobs(n: number) {
    for (let i = 0; i < n; i++) await job(`t${String(i).padStart(3, "0")}`, title({ nurse: 0.95 - i / 1000 }), null);
  }
  const yoursOrder = async () =>
    [...(await matches())]
      .filter(([, m]) => m.applied_at === null)
      .sort(([, a], [, b]) => b.match_score - a.match_score)
      .map(([n, m]) => [n, m.match_score] as const);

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
    // A renamed role changes every matched title, so every match is saved again.
    const renamed = await score([roleOf("nurse", { other: "Registered Nurse" })], { formula: { ...formula, minYours: 10 } });
    assert.equal(renamed.saved, 11);
  });

  it("keeps Yours at its size after an Apply, an Undo and a Move back, once the top-up run scores again", async () => {
    await steppedJobs(30);
    const formula = BY_TITLE({ minYours: 20, cutoff: 101 }); // nothing reaches the cutoff: Yours is exactly 20
    const yours = async () => [...(await matches())].filter(([, m]) => m.applied_at === null).length;
    await score(["nurse"], { formula });
    assert.equal(await yours(), 20);
    // Apply: the job leaves Yours (19 left) until the top-up run brings the next best in.
    await q("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [user, ids.get("t000")]);
    assert.equal(await yours(), 19);
    await score(["nurse"], { formula });
    assert.equal(await yours(), 20);
    // Undo (or Move back): it rejoins Yours (21) until the run trims the last one off.
    await q("update job_matches set applied_at = null where user_id = $1 and job_id = $2", [user, ids.get("t000")]);
    assert.equal(await yours(), 21);
    await score(["nurse"], { formula });
    assert.equal(await yours(), 20);
  });

  it("gives a job the user applied to no place in Yours, however good, nor counts it at the cutoff", async () => {
    await steppedJobs(8);
    await q("insert into job_matches (user_id, job_id, applied_at) values ($1, $2, now())", [user, ids.get("t000")]);
    const stats = await score(["nurse"], { formula: BY_TITLE({ startingPoint: -80, minYours: 2 }) });
    assert.equal(stats.overCutoff, 7);
    assert.equal(stats.yours, 7);
    assert.equal(stats.applied, 1);
  });

  it("gives each job the share of a role's words its title has, the most over the roles, 0 with no words", async () => {
    await job("both", title({ nurse: 0.9 }), null, {}, { words: ["registered", "nurse"] });
    await job("one", title({ nurse: 0.9 }), null, {}, { words: ["nurse", "unit", "manager"] });
    await job("none", title({ nurse: 0.9 }), null, {}, { words: ["chef"] });
    await job("empty", title({ nurse: 0.9 }), null, {}, { words: [] });
    await job("unread", title({ nurse: 0.9 }), null);
    const overlap = async (roles: string[]) => Object.fromEntries([...(await features(roles))].map(([n, j]) => [n, j.title_word_overlap]));
    assert.deepEqual(await overlap(["registered nurse"]), { both: 1, one: 0.5, none: 0, empty: 0, unread: 0 });
    // The best role counts: "nurse" alone is all there in "one".
    assert.deepEqual(await overlap(["registered nurse", "nurse"]), { both: 1, one: 1, none: 0, empty: 0, unread: 0 });
    // A role of no words matches nothing.
    assert.deepEqual(await overlap([""]), { both: 0, one: 0, none: 0, empty: 0, unread: 0 });
  });

  it("gives each job its summary's similarity to the nearest role summary, 0 for a role whose summary isn't embedded", async () => {
    await job("near", { [NURSE]: 0.9 }, null);
    await job("between", { [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, null);
    const jobs = await features(["nurse", "midwife"]);
    close(jobs.get("near")!.role_match, 0.9, "near nurse", 1e-3);
    close(jobs.get("between")!.role_match, 1, "exactly midwife", 1e-3);
    assert.equal((await features(["chef"])).get("near")!.role_match, 0);
  });

  it("matches a job's field when it is the field of the role its summary is nearest", async () => {
    await job("nurse health", title({ nurse: 0.95 }), null, {}, { field: "health" });
    await job("nurse other", title({ nurse: 0.95 }), null, {}, { field: "engineering" });
    await job("astronaut engineering", title({ astronaut: 0.9, nurse: 0.1 }), null, {}, { field: "engineering" });
    await job("astronaut health", title({ astronaut: 0.9, nurse: 0.1 }), null, {}, { field: "health" });
    await job("no field", title({ nurse: 0.95 }), null);
    const fields = async (roles: string[]) => Object.fromEntries([...(await features(roles))].map(([n, j]) => [n, j.field_match]));
    assert.deepEqual(await fields(["nurse", "astronaut"]), {
      "nurse health": true,
      "nurse other": false,
      "astronaut engineering": true,
      "astronaut health": false,
      "no field": false,
    });
    // On a tie the first role's field counts: a title as near both roles takes the first's.
    await q("truncate jobs");
    await job("tie", title({ nurse: 0.5, astronaut: 0.5 }), null, {}, { field: "engineering" });
    assert.equal((await features(["nurse", "astronaut"])).get("tie")!.field_match, false);
    assert.equal((await features(["astronaut", "nurse"])).get("tie")!.field_match, true);
    assert.equal((await features([])).get("tie")!.field_match, false);
  });

  it("without the profile's embedding, counts no ads and gives every job a resume_fit_vs_your_average of 0", async () => {
    await fourJobs();
    const stats = await score(["nurse"], { useProfile: false });
    assert.equal(stats.ads, 0);
    assert.equal(stats.resumeMean, null);
    assert.equal(stats.resumeSd, null);
    const jobs = await features(["nurse"], { useProfile: false });
    assert.ok([...jobs.values()].every((j) => j.resume_fit_vs_your_average === 0));
    assert.equal(jobs.get("a")!.has_ad, true, "the job still has its ad");
  });

  it("gives every ad a resume_fit_vs_your_average of 0 when the user's similarities don't vary", async () => {
    await job("one", title({ nurse: 0.9 }), { [USER_PROFILE]: 0.5 });
    await job("two", title({ nurse: 0.8 }), { [USER_PROFILE]: 0.5 });
    assert.equal((await score(["nurse"])).resumeSd, 0);
    assert.ok([...(await features(["nurse"])).values()].every((j) => j.resume_fit_vs_your_average === 0));
  });

  it("with no roles, gives every job a role_match and gap of 0", async () => {
    await fourJobs();
    const jobs: ScoredJob[] = [...(await features([])).values()];
    assert.equal(jobs.length, 4);
    assert.ok(jobs.every((j) => j.role_match === 0 && j.role_match_gap === 0));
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
    assert.deepEqual(all.at(-1)!, { id: ids.get("t299"), score: all.at(-1)!.score, matchedTitle: "nurse", inYours: false });
    assert.equal(stats.yours, 250);
    assert.equal(stats.applied, 1);
    assert.equal(stats.saved, 251, "every batch's rows counted, the batches saved at once");
    const rows = await matches();
    assert.equal(rows.size, 251);
    assert.equal(new Set([...rows.values()].map((m) => String((m as { scored_at?: Date }).scored_at))).size, 1, "one time for the run");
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
