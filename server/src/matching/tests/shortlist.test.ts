import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { DEFAULT_MATCH_FORMULA, FEATURES, probability, type Feature, type MatchFormula } from "../matchFormula.js";
import { featuresOf, loadFeatures, loadShortlist, type ScoredJob, type Shortlist, type ShortlistArgs } from "../shortlist.js";
import type { Field, RoleSignals } from "../signals.js";

const { DATABASE_URL } = process.env;

// Axes: "nurse" and "astronaut" are each one axis, "midwife" is 0.6 nurse and 0.8 the next axis (so one job's title
// can be near both), and each profile is one axis. A job's title and ad are made of them.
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

// A job title this similar to each role: to "midwife", by default, only what its nurse part gives.
function title({ nurse = 0, midwife = 0.6 * nurse, astronaut = 0 }: { nurse?: number; midwife?: number; astronaut?: number }) {
  return { [NURSE]: nurse, [MIDWIFE_AXIS]: (midwife - 0.6 * nurse) / 0.8, [ASTRONAUT]: astronaut };
}

const close = (actual: number | null | undefined, expected: number, message?: string, within = 1e-4) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < within, `${message ?? ""} ${actual} ≈ ${expected}`);

// The rule for Yours applied to every job: of the jobs not applied to, the minYours with the best p, or every one with
// a p of 0.5 when more have it.
function yoursOf(jobs: ScoredJob[], minYours: number, applied = new Set<string>()): string[] {
  const open = jobs.filter((j) => !applied.has(j.job_id));
  const sorted = open.sort((a, b) => b.p - a.p || (a.job_id < b.job_id ? 1 : -1));
  const likely = open.filter((j) => j.p >= 0.5).length;
  return sorted.slice(0, Math.max(minYours, likely)).map((j) => j.job_id);
}

type Model = Pick<MatchFormula, "intercept" | "weights" | "minYours">;
const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;
const MODEL: Model = {
  intercept: -10,
  weights: {
    roleMatch: 12,
    roleMatchGap: 2,
    fitZ: 0.5,
    hasAd: -0.5,
    levelBelow: -0.3,
    levelFits: 0.2,
    levelOneAbove: -0.4,
    levelTwoAbove: -1.5,
    titleWordOverlap: 0.8,
    levelThreeAbove: -1,
    roleSummaryMatch: 3,
    fieldMatch: 0.3,
  },
  minYours: 10,
};

// Each role's title signals as roleSignals would give them for these tests: its own words, the field the roles' table
// gives it, and a summary of its own (embedded in role_summaries by each test).
const FIELD: Record<string, Field> = { nurse: "health", midwife: "health", astronaut: "engineering", chef: "hospitality" };
const signalsOf = (roles: string[]): RoleSignals[] =>
  roles.map((role) => ({ words: role.split(" "), field: FIELD[role] ?? "other", summary: `Role: ${role}.` }));

// Runs the shortlist SQL against temporary tables of the same names, which the session reads before the real ones, so
// the database's own jobs don't count. Each test fills them; nothing is kept.
describe("shortlist SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  const ids = new Map<string, string>(); // job name to id
  const names = new Map<string, string>(); // id to job name
  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
  const db = { query: async (text: string, values: unknown[]) => q(text, values) as never };

  // A job with this title and ad (similarities as vec makes them), facts, and title signals: its title's words and
  // field and its summary's embedding (by default none of them).
  async function job(
    name: string,
    titled: Record<number, number> | null,
    ad: Record<number, number> | null,
    facts: { seniority?: string; [fact: string]: unknown } = {},
    {
      words = null,
      field = null,
      summary = null,
    }: { words?: string[] | null; field?: string | null; summary?: Record<number, number> | null } = {},
  ) {
    const id = randomUUID();
    ids.set(name, id);
    names.set(id, name);
    await q(
      `insert into jobs (id, title_embedding, content_embedding, raw_data, title_words, title_field, seniority, summary_embedding)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, titled && vec(titled), ad && vec(ad), { facts }, words, field, facts.seniority ?? null, summary && vec(summary, 128)],
    );
  }
  const args = (roles: string[], over: Partial<ShortlistArgs> = {}): ShortlistArgs => ({
    userId: user,
    roles,
    signals: signalsOf(roles),
    useProfile: true,
    levelAt: 0,
    formula: MODEL,
    ...over,
  });
  const shortlist = (roles: string[], over: Partial<ShortlistArgs> = {}): Promise<Shortlist> => loadShortlist(db, args(roles, over));
  const byName = (list: Shortlist) => new Map(list.jobs.map((j) => [names.get(j.job_id)!, j]));
  const yoursNames = (list: Shortlist) =>
    list.jobs
      .filter((j) => j.in_yours)
      .map((j) => names.get(j.job_id)!)
      .sort();

  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table jobs (id uuid primary key, title_embedding vector(768), content_embedding vector(768), raw_data jsonb,
             title_words text[], title_field text, seniority text, summary_embedding halfvec(128)) on commit drop`);
    await q("create temporary table role_summaries (summary text primary key, embedding halfvec(128)) on commit drop");
    await q("create temporary table custom_titles (title text primary key, embedding vector(768)) on commit drop");
    await q("create temporary table profiles (id uuid primary key, profile_embedding vector(768)) on commit drop");
    await q("create temporary table job_matches (user_id uuid, job_id uuid, applied_at timestamptz) on commit drop");
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  beforeEach(async () => {
    await q("truncate jobs, custom_titles, role_summaries, profiles, job_matches");
    ids.clear();
    names.clear();
    await q("insert into custom_titles values ('nurse', $1), ('midwife', $2), ('astronaut', $3)", [
      vec({ [NURSE]: 1 }),
      vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }),
      vec({ [ASTRONAUT]: 1 }),
    ]);
    await q("insert into profiles values ($1, $2), ($3, $4)", [user, vec({ [USER_PROFILE]: 1 }), other, vec({ [OTHER_PROFILE]: 1 })]);
    // Summaries on the same axes as titles: "Role: midwife." is 0.6 nurse and 0.8 the next axis.
    await q("insert into role_summaries values ('Role: nurse.', $1), ('Role: midwife.', $2), ('Role: astronaut.', $3)", [
      vec({ [NURSE]: 1 }, 128),
      vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }, 128),
      vec({ [ASTRONAUT]: 1 }, 128),
    ]);
  });

  // a: the user's best title; b: near both roles, nurse the nearer, with their best ad; c: a weak title and ad; d: no ad.
  async function fourJobs() {
    await job("a", title({ nurse: 0.95 }), { [USER_PROFILE]: 0.5, [OTHER_PROFILE]: 0.1 });
    await job("b", title({ nurse: 0.9, midwife: 0.85 }), { [USER_PROFILE]: 0.7, [OTHER_PROFILE]: 0.1 });
    await job("c", title({ nurse: 0.4 }), { [USER_PROFILE]: 0.3, [OTHER_PROFILE]: 0.1 });
    await job("d", title({ nurse: 0.8 }), null);
  }

  it("gives each job its nearest role's similarity, the gap to the user's best, its ad's z-score and whether it has an ad", async () => {
    await fourJobs();
    const list = await shortlist(["nurse", "midwife"]);
    const sd = Math.sqrt((0 ** 2 + 0.2 ** 2 + 0.2 ** 2) / 3); // the population sd of 0.5, 0.7 and 0.3
    assert.equal(list.stats.ads, 3);
    close(list.stats.resumeMean, 0.5, "mean");
    close(list.stats.resumeSd, sd, "sd");
    close(list.stats.roles[0]!.best, 0.95, "nurse's best");
    close(list.stats.roles[1]!.best, 0.85, "midwife's best");
    const jobs = byName(list);
    const expect = { a: [0.95, 0, 0, true], b: [0.9, -0.05, 0.2 / sd, true], c: [0.4, -0.55, -0.2 / sd, true], d: [0.8, -0.15, 0, false] };
    for (const [name, [match, gap, z, ad]] of Object.entries(expect)) {
      const j = jobs.get(name)!;
      close(j.role_match, match as number, `${name} role_match`);
      close(j.role_match_gap, gap as number, `${name} role_match_gap`);
      close(j.fit_z, z as number, `${name} fit_z`);
      assert.equal(j.has_ad, ad, `${name} has_ad`);
    }
  });

  it("works out p as the model does from the features", async () => {
    await fourJobs();
    await job("senior", title({ nurse: 0.93 }), { [USER_PROFILE]: 0.6 }, { seniority: "senior" });
    await job("graduate", title({ nurse: 0.85 }), { [USER_PROFILE]: 0.4 }, { seniority: "graduate" });
    for (const levelAt of [0, 2]) {
      const list = await shortlist(["nurse", "midwife"], { levelAt });
      assert.equal(list.jobs.length, 6);
      for (const j of list.jobs) close(j.p, probability(MODEL, featuresOf(j)), `${names.get(j.job_id)} at ${levelAt}`, 1e-12);
    }
  });

  it("counts a job's levels above the user's from its stated seniority, -1 below it, null when it states none", async () => {
    const seniorities = ["intern", "graduate", "entry", "mid", "senior", "lead", "exec"];
    for (const seniority of seniorities) await job(seniority, title({ nurse: 0.9 }), null, { seniority });
    await job("none", title({ nurse: 0.9 }), null);
    const gaps = async (levelAt: number) =>
      Object.fromEntries([...byName(await shortlist(["nurse"], { levelAt })).entries()].map(([name, j]) => [name, j.level_gap]));
    // entry
    assert.deepEqual(await gaps(0), { intern: 0, graduate: 0, entry: 0, mid: 2, senior: 3, lead: 4, exec: 5, none: null });
    // mid
    assert.deepEqual(await gaps(2), { intern: -1, graduate: -1, entry: -1, mid: 0, senior: 1, lead: 2, exec: 3, none: null });
    // junior: entry covers it
    assert.equal((await gaps(1)).entry, 0);
  });

  // Titles 0.95 down to 0.88 with no ad: a p of 0.5 or more for the four at 0.92 and above.
  async function eightJobs() {
    for (let i = 0; i < 8; i++) await job(`t${95 - i}`, title({ nurse: 0.95 - i / 100 }), null);
  }
  const CUT: Model = { intercept: -91.5, weights: { ...zero, roleMatch: 100 }, minYours: 2 };

  it("puts the minYours jobs with the best p in Yours, or every job with a p of 0.5 or more when more have it", async () => {
    await eightJobs();
    const likely = await shortlist(["nurse"], { formula: CUT });
    assert.equal(likely.stats.likely, 4);
    assert.deepEqual(yoursNames(likely), ["t92", "t93", "t94", "t95"]);
    const more = await shortlist(["nurse"], { formula: { ...CUT, minYours: 6 } });
    assert.equal(more.stats.likely, 4);
    assert.deepEqual(yoursNames(more), ["t90", "t91", "t92", "t93", "t94", "t95"]);
    assert.ok(more.jobs.every((j) => j.in_yours));
  });

  it("breaks a tie in p by the job's id, the higher first", async () => {
    await job("x", title({ nurse: 0.9 }), null);
    await job("y", title({ nurse: 0.9 }), null);
    const list = await shortlist(["nurse"], { formula: { ...CUT, intercept: -100, minYours: 1 } });
    assert.deepEqual(
      list.jobs.map((j) => j.job_id),
      [[ids.get("x")!, ids.get("y")!].sort().at(-1)],
    );
  });

  it("lists a job the user applied to though it isn't in Yours, as not in it; a match not applied to isn't listed", async () => {
    await eightJobs();
    await q("insert into job_matches values ($1, $2, now()), ($1, $3, null), ($4, $5, now())", [
      user,
      ids.get("t88"),
      ids.get("t89"),
      other,
      ids.get("t90"),
    ]);
    const jobs = byName(await shortlist(["nurse"], { formula: CUT }));
    assert.deepEqual([...jobs.keys()].sort(), ["t88", "t92", "t93", "t94", "t95"]);
    assert.equal(jobs.get("t88")!.in_yours, false);
    close(jobs.get("t88")!.p, probability(CUT, featuresOf(jobs.get("t88")!)), "its p", 1e-12);
  });

  it("gives a job the user applied to no place in Yours, however good, nor counts it as likely", async () => {
    await eightJobs();
    await q("insert into job_matches values ($1, $2, now())", [user, ids.get("t95")]);
    const list = await shortlist(["nurse"], { formula: { ...CUT, minYours: 6 } });
    assert.deepEqual(yoursNames(list), ["t89", "t90", "t91", "t92", "t93", "t94"]);
    assert.equal(byName(list).get("t95")!.in_yours, false);
    assert.equal(list.stats.likely, 3, "t92 to t94");
  });

  // 120 jobs of every kind, from a fixed seed: titles near and far, ads or none, every seniority or none, title words,
  // fields and summaries of each role or none.
  async function manyJobs() {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T>(values: T[]) => values[Math.floor(next() * values.length)]!;
    const seniorities = [null, "intern", "graduate", "entry", "mid", "senior", "lead", "exec"];
    for (let i = 0; i < 120; i++) {
      const seniority = pick(seniorities);
      const ad = next() < 0.8 ? { [USER_PROFILE]: next() * 0.9 } : null;
      await job(`j${i}`, title({ nurse: 0.3 + next() * 0.65, astronaut: next() * 0.2 }), ad, seniority ? { seniority } : {}, {
        words: pick([null, [], ["nurse"], ["registered", "nurse"], ["astronaut"], ["chef"]]),
        field: pick([null, "health", "engineering", "hospitality"]),
        summary: next() < 0.9 ? { [NURSE]: next() * 0.9, [ASTRONAUT]: next() * 0.3 } : null,
      });
    }
  }

  it("gives exactly the Yours of scoring every job, and every listed job its p", async () => {
    await manyJobs();
    await job("untitled", null, { [USER_PROFILE]: 0.99 });
    // Applied to: j0, and the three jobs with the best p under this test's model, which would otherwise be in Yours.
    const best = (await loadFeatures(db, args(["nurse", "astronaut"]))).sort((a, b) => b.p - a.p).slice(0, 3);
    const applied = new Set([ids.get("j0")!, ...best.map((j) => j.job_id)]);
    for (const id of applied) await q("insert into job_matches values ($1, $2, now())", [user, id]);
    const models: [string, Model][] = [
      ["the default model", { ...DEFAULT_MATCH_FORMULA, minYours: 10 }],
      ["this test's model", MODEL],
      [
        "levels above weigh heavily",
        { ...MODEL, weights: { ...MODEL.weights, levelOneAbove: -10, levelTwoAbove: -20, levelThreeAbove: -5 } },
      ],
      [
        "title signals weigh heavily",
        { ...MODEL, weights: { ...MODEL.weights, titleWordOverlap: 10, roleSummaryMatch: 20, fieldMatch: 5 } },
      ],
      ["most jobs likely", { ...MODEL, intercept: -6 }],
      ["a minimum of one", { ...MODEL, minYours: 1 }],
    ];
    for (const [name, formula] of models)
      for (const levelAt of [0, 2, 5]) {
        const every = await loadFeatures(db, args(["nurse", "astronaut"], { formula, levelAt }));
        assert.equal(every.length, 120, "every job with a title");
        const at = `${name}, level ${levelAt}`;
        for (const j of every) close(j.p, probability(formula, featuresOf(j)), `${at}: ${names.get(j.job_id)} p`, 1e-12);
        const list = await shortlist(["nurse", "astronaut"], { formula, levelAt });
        assert.deepEqual(
          list.jobs
            .filter((j) => j.in_yours)
            .map((j) => j.job_id)
            .sort(),
          yoursOf(every, formula.minYours, applied).sort(),
          at,
        );
        assert.equal(list.stats.likely, every.filter((j) => j.p >= 0.5 && !applied.has(j.job_id)).length, `${at}: likely`);
        const scored = new Map(every.map((j) => [j.job_id, j]));
        for (const j of list.jobs)
          assert.deepEqual(
            { ...j, in_yours: undefined },
            { ...scored.get(j.job_id)!, in_yours: undefined },
            `${at}: ${names.get(j.job_id)}`,
          );
        assert.deepEqual(
          list.jobs
            .filter((j) => !j.in_yours)
            .map((j) => j.job_id)
            .sort(),
          [...applied].sort(),
          `${at}: every job applied to, and only those, listed outside Yours`,
        );
      }
  });

  it("gives each job the share of a role's words its title has, the most over the roles, 0 with no words", async () => {
    await job("both", title({ nurse: 0.9 }), null, {}, { words: ["registered", "nurse"] });
    await job("one", title({ nurse: 0.9 }), null, {}, { words: ["nurse", "unit", "manager"] });
    await job("none", title({ nurse: 0.9 }), null, {}, { words: ["chef"] });
    await job("empty", title({ nurse: 0.9 }), null, {}, { words: [] });
    await job("unread", title({ nurse: 0.9 }), null);
    const overlap = async (signals: RoleSignals[]) =>
      Object.fromEntries(
        [
          ...byName(
            await shortlist(
              signals.map((r) => r.summary),
              { signals },
            ),
          ).entries(),
        ].map(([n, j]) => [n, j.title_word_overlap]),
      );
    const role = (words: string[]): RoleSignals => ({ words, field: "health", summary: words.join(" ") });
    assert.deepEqual(await overlap([role(["registered", "nurse"])]), { both: 1, one: 0.5, none: 0, empty: 0, unread: 0 });
    // The best role counts: "nurse" alone is all there in "one".
    assert.deepEqual(await overlap([role(["registered", "nurse"]), role(["nurse"])]), { both: 1, one: 1, none: 0, empty: 0, unread: 0 });
    // A role of no words matches nothing.
    assert.deepEqual(await overlap([role([])]), { both: 0, one: 0, none: 0, empty: 0, unread: 0 });
  });

  it("gives each job its summary's similarity to the nearest role summary, 0 without a summary embedding", async () => {
    await job("near", title({ nurse: 0.9 }), null, {}, { summary: { [NURSE]: 0.9 } });
    await job("between", title({ nurse: 0.9 }), null, {}, { summary: { [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 } });
    await job("none", title({ nurse: 0.9 }), null);
    const jobs = byName(await shortlist(["nurse", "midwife"]));
    close(jobs.get("near")!.role_summary_match, 0.9, "near nurse", 1e-3);
    close(jobs.get("between")!.role_summary_match, 1, "exactly midwife", 1e-3);
    assert.equal(jobs.get("none")!.role_summary_match, 0);
    // A role whose summary isn't embedded counts for nothing.
    const unembedded = byName(await shortlist(["chef"]));
    assert.equal(unembedded.get("near")!.role_summary_match, 0);
  });

  it("matches a job's field when it is the field of the role its title is nearest", async () => {
    await job("nurse health", title({ nurse: 0.95 }), null, {}, { field: "health" });
    await job("nurse other", title({ nurse: 0.95 }), null, {}, { field: "engineering" });
    await job("astronaut engineering", title({ astronaut: 0.9, nurse: 0.1 }), null, {}, { field: "engineering" });
    await job("astronaut health", title({ astronaut: 0.9, nurse: 0.1 }), null, {}, { field: "health" });
    await job("no field", title({ nurse: 0.95 }), null);
    const fields = async (roles: string[]) =>
      Object.fromEntries([...byName(await shortlist(roles)).entries()].map(([n, j]) => [n, j.field_match]));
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
    assert.equal(byName(await shortlist(["nurse", "astronaut"])).get("tie")!.field_match, false);
    assert.equal(byName(await shortlist(["astronaut", "nurse"])).get("tie")!.field_match, true);
    assert.equal(byName(await shortlist([])).get("tie")!.field_match, false);
  });

  it("without the profile's embedding, counts no ads and gives every job a fit_z of 0", async () => {
    await fourJobs();
    const list = await shortlist(["nurse"], { useProfile: false });
    assert.equal(list.stats.ads, 0);
    assert.equal(list.stats.resumeMean, null);
    assert.equal(list.stats.resumeSd, null);
    assert.ok(list.jobs.every((j) => j.fit_z === 0));
    assert.equal(byName(list).get("a")!.has_ad, true, "the job still has its ad");
  });

  it("gives every ad a fit_z of 0 when the user's similarities don't vary", async () => {
    await job("one", title({ nurse: 0.9 }), { [USER_PROFILE]: 0.5 });
    await job("two", title({ nurse: 0.8 }), { [USER_PROFILE]: 0.5 });
    const list = await shortlist(["nurse"]);
    assert.equal(list.stats.resumeSd, 0);
    assert.ok(list.jobs.every((j) => j.fit_z === 0));
  });

  it("with no roles, gives every job a role_match and gap of 0", async () => {
    await fourJobs();
    const list = await shortlist([]);
    assert.deepEqual(list.stats.roles, []);
    assert.equal(list.jobs.length, 4);
    assert.ok(list.jobs.every((j) => j.role_match === 0 && j.role_match_gap === 0));
  });

  it("gives a role with no embedding no best, matching jobs by the others", async () => {
    await fourJobs();
    const list = await shortlist(["nurse", "chef"]);
    assert.deepEqual(list.stats.roles[1], { title: "chef", best: null });
    close(byName(list).get("a")!.role_match, 0.95);
  });

  it("leaves out a job with no title embedding, its ad not counting in the user's mean", async () => {
    await fourJobs();
    await job("untitled", null, { [USER_PROFILE]: 0.99 });
    const list = await shortlist(["nurse"]);
    assert.ok(!byName(list).has("untitled"));
    assert.equal(list.stats.ads, 3);
    close(list.stats.resumeMean, 0.5);
  });

  it("returns each job's facts", async () => {
    await fourJobs();
    await job("facts", title({ nurse: 0.95 }), null, { seniority: "senior", citizenship: "citizen" });
    assert.deepEqual(byName(await shortlist(["nurse"])).get("facts")!.facts, { seniority: "senior", citizenship: "citizen" });
  });

  it("gives a p of 0 or 1, not an error, however large the logit", async () => {
    await fourJobs();
    const huge = await shortlist(["nurse"], { formula: { ...MODEL, intercept: 1e6 } });
    assert.ok(huge.jobs.every((j) => j.p > 0.999999));
    const tiny = await shortlist(["nurse"], { formula: { ...MODEL, intercept: -1e6 } });
    assert.ok(tiny.jobs.every((j) => j.p < 1e-6));
  });
});
