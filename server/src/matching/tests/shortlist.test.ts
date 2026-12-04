import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { DEFAULT_MATCH_FORMULA, MAX_SCORE, MIN_SCORE, matchScore } from "../matchFormula.js";
import { loadShortlist, type Shortlist, type ShortlistArgs, type ShortlistedJob } from "../shortlist.js";

const { DATABASE_URL } = process.env;

// Axes: "nurse" and "astronaut" are each one axis, "midwife" is 0.6 nurse and 0.8 the next axis (so one job's title
// can be near both), and each profile is one axis. A job's title and ad are made of them.
const NURSE = 0;
const MIDWIFE_AXIS = 1;
const ASTRONAUT = 2;
const USER_PROFILE = 10;
const OTHER_PROFILE = 11;

// A unit vector with these components, the rest of its length on the last axis, which no role or profile has.
function vec(parts: Record<number, number>): string {
  const values = new Array<number>(768).fill(0);
  let sum = 0;
  for (const [axis, value] of Object.entries(parts)) {
    values[Number(axis)] = value;
    sum += value ** 2;
  }
  if (sum > 1 + 1e-9) throw new Error(`components longer than a unit vector: ${JSON.stringify(parts)}`);
  values[767] = Math.sqrt(Math.max(0, 1 - sum));
  return `[${values.join(",")}]`;
}

// A job title this similar to each role: to "midwife", by default, only what its nurse part gives.
function title({ nurse = 0, midwife = 0.6 * nurse, astronaut = 0 }: { nurse?: number; midwife?: number; astronaut?: number }) {
  return { [NURSE]: nurse, [MIDWIFE_AXIS]: (midwife - 0.6 * nurse) / 0.8, [ASTRONAUT]: astronaut };
}

const close = (actual: number | null | undefined, expected: number, message?: string) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < 1e-4, `${message ?? ""} ${actual} ≈ ${expected}`);

// Runs the shortlist SQL against temporary tables of the same names, which the session reads before the real ones, so
// the database's own jobs don't count. Each test fills them; nothing is kept.
describe("shortlist SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  const ids = new Map<string, string>(); // job name to id
  const names = new Map<string, string>(); // id to job name
  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
  const FORMULA = { margin: 0.05, floor: 0.75, resumePct: 10, topN: 3, titleWeight: 0.6, resumeWeight: 0.4, minShortlist: 0 };

  async function job(name: string, titled: Record<number, number> | null, ad: Record<number, number> | null, facts: object = {}) {
    const id = randomUUID();
    ids.set(name, id);
    names.set(id, name);
    await q("insert into jobs (id, title_embedding, content_embedding, raw_data) values ($1, $2, $3, $4)", [
      id,
      titled && vec(titled),
      ad && vec(ad),
      { facts },
    ]);
  }
  async function shortlist(roles: string[], over: Partial<ShortlistArgs> = {}): Promise<Shortlist> {
    return loadShortlist(
      { query: async (text, values) => q(text, values) as never },
      { userId: user, roles, useProfile: true, formula: FORMULA, ...over },
    );
  }
  const byName = (list: Shortlist) => new Map(list.jobs.map((j) => [names.get(j.job_id)!, j]));

  before(async () => {
    await client.connect();
    await q("begin");
    await q(`create temporary table jobs (id uuid primary key, title_embedding vector(768), content_embedding vector(768), raw_data jsonb)
             on commit drop`);
    await q("create temporary table custom_titles (title text primary key, embedding vector(768)) on commit drop");
    await q("create temporary table profiles (id uuid primary key, profile_embedding vector(768)) on commit drop");
    await q("create temporary table job_matches (user_id uuid, job_id uuid, applied_at timestamptz) on commit drop");
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  beforeEach(async () => {
    await q("truncate jobs, custom_titles, profiles, job_matches");
    ids.clear();
    names.clear();
    await q("insert into custom_titles values ('nurse', $1), ('midwife', $2), ('astronaut', $3)", [
      vec({ [NURSE]: 1 }),
      vec({ [NURSE]: 0.6, [MIDWIFE_AXIS]: 0.8 }),
      vec({ [ASTRONAUT]: 1 }),
    ]);
    await q("insert into profiles values ($1, $2), ($3, $4)", [user, vec({ [USER_PROFILE]: 1 }), other, vec({ [OTHER_PROFILE]: 1 })]);
  });

  // 40 jobs with ads: the titled ones below and fillers, whose titles are far from every role.
  async function fortyJobs(): Promise<number[]> {
    const resume: number[] = [];
    const add = async (name: string, sims: Parameters<typeof title>[0], r: number) => {
      resume.push(r);
      await job(name, title(sims), { [USER_PROFILE]: r, [OTHER_PROFILE]: 0.1 });
    };
    await add("n1", { nurse: 0.95, midwife: 0.57 }, 0.5); // best nurse title: cutoff 0.90
    await add("n2", { nurse: 0.925, midwife: 0.555 }, 0.55);
    await add("n3", { nurse: 0.9005, midwife: 0.54 }, 0.6);
    await add("n4", { nurse: 0.8995, midwife: 0.54 }, 0.45);
    await add("m1", { nurse: 0.5, midwife: 0.86 }, 0.4); // best midwife title: cutoff 0.81
    await add("m2", { nurse: 0.91, midwife: 0.85 }, 0.42);
    await add("r1", { nurse: 0.2, midwife: 0.12 }, 0.9); // the user's three nearest ads
    await add("r2", { nurse: 0.2, midwife: 0.12 }, 0.85);
    await add("r3", { nurse: 0.2, midwife: 0.12 }, 0.8);
    await add("r4", { nurse: 0.2, midwife: 0.12 }, 0.79); // fourth: past topN
    for (let i = 0; i < 30; i++) await add(`f${i}`, { nurse: 0.2, midwife: 0.12, astronaut: 0.3 }, 0.1 + i * 0.01);
    return resume;
  }

  // percentile_cont: the value a fraction of the way through the sorted values, between two of them when it falls there.
  const percentile = (values: number[], at: number) => {
    const sorted = [...values].sort((a, b) => a - b);
    const pos = at * (sorted.length - 1);
    const below = Math.floor(pos);
    return sorted[below]! + (pos - below) * ((sorted[below + 1] ?? sorted[below]!) - sorted[below]!);
  };
  const topMean = (values: number[]) =>
    [...values]
      .sort((a, b) => b - a)
      .slice(0, 10)
      .reduce((a, b) => a + b, 0) / Math.min(10, values.length);
  const resumeFit = (values: number[], value: number) => {
    const [low, high] = [percentile(values, 0.1), topMean(values)];
    return Math.min(1, Math.max(0, (value - low) / (high - low)));
  };
  // matchScore with fixed weights and no level or cap, for checking scores across the edge cases.
  const SCORE = { ...DEFAULT_MATCH_FORMULA, titleWeight: 0.6, resumeWeight: 0.4 };
  const scoreOf = (j: ShortlistedJob) => matchScore(SCORE, { titleFit: j.title_fit, resumeFit: j.resume_fit }, { level: null, unmet: [] });
  const assertScoresInRange = (list: Shortlist) => {
    for (const j of list.jobs) {
      const s = scoreOf(j);
      assert.ok(s >= MIN_SCORE && s <= MAX_SCORE, `${names.get(j.job_id)}: ${s}`);
    }
  };

  it("shortlists every job within the margin of each role's best title, placing its title between the floor and the best", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"]);
    close(list.stats.roles[0]!.best, 0.95, "best");
    close(list.stats.roles[0]!.cutoff, 0.9, "cutoff");
    const jobs = byName(list);
    assert.ok(jobs.get("n1")!.by_title && jobs.get("n3")!.by_title && jobs.get("m2")!.by_title);
    assert.ok(!jobs.has("n4"), "just under the cutoff");
    close(jobs.get("n1")!.title_fit, 1);
    close(jobs.get("n2")!.title_fit, 0.875); // (0.925 - 0.75) / (0.95 - 0.75)
    close(jobs.get("n3")!.title_fit, 0.7525);
    close(jobs.get("m2")!.title_fit, 0.8);
    assert.equal(jobs.get("n1")!.matched_title, "nurse");
  });

  it("adds the user's top resume percent of jobs by their ad, at most topN, whatever their title", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"]);
    assert.equal(list.stats.ads, 40);
    assert.equal(list.stats.resumePlaces, 3, "10% of 40 is 4, capped at 3");
    const jobs = byName(list);
    for (const name of ["r1", "r2", "r3"]) {
      assert.ok(jobs.get(name)!.by_resume && !jobs.get(name)!.by_title, name);
      assert.equal(jobs.get(name)!.title_fit, 0, `${name}: its title is under the floor`);
      assert.equal(jobs.get(name)!.matched_title, "nurse", `${name}: the role nearest its title`);
    }
    assert.ok(!jobs.has("r4"));
    assert.deepEqual([...jobs.keys()].sort(), ["m2", "n1", "n2", "n3", "r1", "r2", "r3"]);

    const fewer = await shortlist(["nurse"], { formula: { ...FORMULA, resumePct: 2 } });
    assert.equal(fewer.stats.resumePlaces, 1, "2% of 40, rounded up");
  });

  it("gives a job its ad found a titleFit from the floor, though its title is under the cutoff", async () => {
    await fortyJobs();
    await job("near", title({ nurse: 0.8 }), { [USER_PROFILE]: 0.99 });
    const near = byName(await shortlist(["nurse"])).get("near")!;
    assert.ok(near.by_resume && !near.by_title);
    close(near.title_fit, 0.25); // (0.8 - 0.75) / (0.95 - 0.75)
  });

  it("places each ad between the user's 10th percentile and the mean of their top 10, a job with no ad near the middle", async () => {
    const resume = await fortyJobs();
    await job("noad", title({ nurse: 0.94 }), null);
    await job("weakest", title({ nurse: 0.93 }), { [USER_PROFILE]: 0 });
    resume.push(0);
    const list = await shortlist(["nurse"]);
    close(list.stats.resumeLow, percentile(resume, 0.1), "low");
    close(list.stats.resumeHigh, topMean(resume), "high");
    const jobs = byName(list);
    close(jobs.get("n1")!.resume_fit, resumeFit(resume, 0.5));
    close(jobs.get("r1")!.resume_fit, 1, "above the top 10's mean");
    close(jobs.get("weakest")!.resume_fit, 0, "below the 10th percentile");
    close(jobs.get("noad")!.title_fit, 0.95);
    close(jobs.get("noad")!.resume_fit, 0.4 + 0.2 * 0.95);
  });

  it("L3: gives a job with no ad a resumeFit between 0.4 and 0.6, higher the closer its title", async () => {
    await fortyJobs();
    await job("far", title({ nurse: 0.2 }), null);
    await job("near", title({ nurse: 0.94 }), null);
    await job("best", title({ nurse: 0.95 }), null);
    await q("insert into job_matches values ($1, $2, now()), ($1, $3, now()), ($1, $4, now())", [
      user,
      ids.get("far"),
      ids.get("near"),
      ids.get("best"),
    ]);
    const jobs = byName(await shortlist(["nurse"]));
    close(jobs.get("far")!.resume_fit, 0.4);
    close(jobs.get("near")!.resume_fit, 0.4 + 0.2 * 0.95);
    close(jobs.get("best")!.resume_fit, 0.6);
    for (const j of ["far", "near", "best"]) assert.ok(jobs.get(j)!.resume_fit >= 0.4 && jobs.get(j)!.resume_fit <= 0.6, j);
  });

  it("gives every ad a resumeFit of 0.5 when the user's anchors are within 0.005", async () => {
    for (let i = 0; i < 12; i++) await job(`same${i}`, title({ nurse: 0.9 - i * 0.001 }), { [USER_PROFILE]: 0.5 + i * 0.0001 });
    const list = await shortlist(["nurse"]);
    for (const j of list.jobs) assert.equal(j.resume_fit, 0.5);
  });

  it("gives ads with the same similarity the same resumeFit", async () => {
    await fortyJobs();
    await job("twin1", title({ nurse: 0.93 }), { [USER_PROFILE]: 0.555 });
    await job("twin2", title({ nurse: 0.92 }), { [USER_PROFILE]: 0.555 });
    const jobs = byName(await shortlist(["nurse"]));
    assert.equal(jobs.get("twin1")!.resume_fit, jobs.get("twin2")!.resume_fit);
  });

  it("L1, L2: never fits a job less when its title or its ad is closer, all else equal", async () => {
    await fortyJobs();
    const steps = [0.9, 0.91, 0.925, 0.94, 0.95];
    for (const [i, t] of steps.entries()) {
      await job(`title${i}`, title({ nurse: t }), { [USER_PROFILE]: 0.47 }); // the same ad similarity
      await job(`ad${i}`, title({ nurse: 0.93 }), { [USER_PROFILE]: 0.46 + i * 0.03 }); // the same title
    }
    const list = await shortlist(["nurse"]);
    const jobs = byName(list);
    for (let i = 1; i < steps.length; i++) {
      const [lower, higher] = [jobs.get(`title${i - 1}`)!, jobs.get(`title${i}`)!];
      assert.ok(higher.title_fit >= lower.title_fit && higher.resume_fit === lower.resume_fit, `title ${i}`);
      assert.ok(scoreOf(higher) >= scoreOf(lower), `a closer title scores no lower: ${i}`);
      const [weaker, stronger] = [jobs.get(`ad${i - 1}`)!, jobs.get(`ad${i}`)!];
      assert.ok(stronger.resume_fit >= weaker.resume_fit && stronger.title_fit === weaker.title_fit, `ad ${i}`);
      assert.ok(scoreOf(stronger) >= scoreOf(weaker), `a closer ad scores no lower: ${i}`);
    }
    assertScoresInRange(list);
  });

  it("takes the union of the roles' jobs, each job's titleFit its nearest role's on one scale, the best of every role's best", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse", "midwife"]);
    close(list.stats.roles[1]!.best, 0.86);
    close(list.stats.roles[1]!.cutoff, 0.81);
    const jobs = byName(list);
    assert.ok(jobs.has("m1") && jobs.has("n1"));
    close(jobs.get("m1")!.title_fit, 0.55, "(0.86 - 0.75) / (0.95 - 0.75): midwife's best isn't lifted to 1");
    assert.equal(jobs.get("m1")!.matched_title, "midwife");
    close(jobs.get("m2")!.title_fit, 0.8, "nurse's (0.91 - 0.75) / 0.2 over midwife's 0.5");
    assert.equal(jobs.get("m2")!.matched_title, "nurse");
    close(jobs.get("n1")!.title_fit, 1);
    assert.equal(jobs.get("n1")!.matched_title, "nurse");
    assertScoresInRange(list);
  });

  it("gives a role whose best title is under the floor no title matches and no titleFit, the resume route still working", async () => {
    await fortyJobs();
    const list = await shortlist(["astronaut"]);
    close(list.stats.roles[0]!.best, 0.3);
    close(list.stats.roles[0]!.cutoff, 0.75);
    assert.deepEqual(list.jobs.map((j) => names.get(j.job_id)).sort(), ["r1", "r2", "r3"]);
    assert.ok(list.jobs.every((j) => j.title_fit === 0 && !j.by_title));
    assertScoresInRange(list);
  });

  it("gives a role's floor as its cutoff when the best is less than the margin above it", async () => {
    await fortyJobs();
    await q("delete from jobs where id = any($1)", [[ids.get("m1"), ids.get("m2")]]);
    await job("mw", title({ midwife: 0.78 }), { [USER_PROFILE]: 0.3 });
    const list = await shortlist(["midwife"]);
    close(list.stats.roles[0]!.cutoff, 0.75, "the floor, above 0.78 - 0.05");
    close(byName(list).get("mw")!.title_fit, 1);
  });

  it("gives every title at the floor or above a titleFit of 1, and every other 0, when the best is within 0.01 of the floor", async () => {
    await fortyJobs();
    await q("delete from jobs where id = any($1)", [[ids.get("m1"), ids.get("m2")]]);
    await job("mw1", title({ midwife: 0.758 }), { [USER_PROFILE]: 0.95 });
    await job("mw2", title({ midwife: 0.752 }), { [USER_PROFILE]: 0.3 });
    await job("mw3", title({ midwife: 0.74 }), { [USER_PROFILE]: 0.96 }); // under the floor: its ad finds it
    const list = await shortlist(["midwife"]);
    close(list.stats.roles[0]!.best, 0.758);
    const jobs = byName(list);
    close(jobs.get("mw1")!.title_fit, 1);
    close(jobs.get("mw2")!.title_fit, 1);
    assert.equal(jobs.get("mw3")!.title_fit, 0);
    assertScoresInRange(list);
  });

  it("works with no roles, the resume route alone", async () => {
    await fortyJobs();
    const list = await shortlist([]);
    assert.deepEqual(list.stats.roles, []);
    assert.equal(list.jobs.length, 3);
    assert.ok(list.jobs.every((j) => j.by_resume && j.matched_title === null && j.title_fit === 0));
    assertScoresInRange(list);
  });

  it("grades a job the user applied to that neither route found", async () => {
    await fortyJobs();
    await q("insert into job_matches values ($1, $2, now()), ($1, $3, null)", [user, ids.get("f0"), ids.get("f1")]);
    const jobs = byName(await shortlist(["nurse"]));
    assert.ok(jobs.has("f0"), "applied");
    assert.ok(!jobs.has("f1"), "a match not applied to");
    assert.ok(!jobs.get("f0")!.by_title && !jobs.get("f0")!.by_resume);
    assert.equal(jobs.get("f0")!.title_fit, 0);
  });

  it("leaves out a job with no title embedding", async () => {
    await fortyJobs();
    await job("untitled", null, { [USER_PROFILE]: 0.99 });
    const jobs = byName(await shortlist(["nurse"]));
    assert.ok(!jobs.has("untitled"));
    assert.ok(jobs.has("r3"), "it takes no resume place");
  });

  it("returns each job's facts", async () => {
    await fortyJobs();
    await job("facts", title({ nurse: 0.95 }), null, { seniority: "senior" });
    assert.deepEqual(byName(await shortlist(["nurse"])).get("facts")!.facts, { seniority: "senior" });
  });

  it("without the profile's embedding, takes no job by its ad and grades every job as having no ad", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"], { useProfile: false });
    assert.equal(list.stats.ads, 0);
    assert.equal(list.stats.resumeLow, null);
    const jobs = byName(list);
    assert.ok(!jobs.has("r1"));
    for (const j of list.jobs) close(j.resume_fit, 0.4 + 0.2 * j.title_fit);
    assertScoresInRange(list);
  });

  it("gives a role with no embedding no best or cutoff, and no title matches", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse", "chef"]);
    assert.deepEqual(list.stats.roles[1], { title: "chef", best: null, cutoff: null });
    assert.ok(byName(list).has("n1"));
  });

  it("offers the best other open jobs by base score, ads first, for the places the minimum still needs", async () => {
    await fortyJobs();
    await job("noad", title({ nurse: 0.89 }), null); // the highest base of the rest, but no ad
    await q("insert into job_matches values ($1, $2, now())", [user, ids.get("r1")]); // applied: counts for nothing
    const list = await shortlist(["nurse"], { formula: { ...FORMULA, minShortlist: 10 }, fillPool: 2 });
    assert.equal(list.jobs.length, 7);
    assert.equal(list.stats.toFill, 4, "10 less the 6 not applied to");
    assert.equal(list.fillLimit, 6);
    assert.equal(list.fill.length, 6);
    const fill = list.fill.map((j) => names.get(j.job_id));
    assert.deepEqual(fill.slice(0, 2), ["n4", "r4"], "n4's title and r4's ad give the two highest bases");
    assert.ok(!fill.includes("noad"), "ads first");
    for (let i = 1; i < list.fill.length; i++) assert.ok(list.fill[i - 1]!.base >= list.fill[i]!.base);
    const n4 = list.fill[0]!;
    close(n4.base, MIN_SCORE + (MAX_SCORE - MIN_SCORE) * (0.6 * n4.title_fit + 0.4 * n4.resume_fit));
    assert.ok(list.fill.every((j) => j.has_ad && !j.by_title && !j.by_resume));
  });

  it("offers no-ad jobs only after every job with an ad", async () => {
    await fortyJobs();
    await job("noad", title({ nurse: 0.89 }), null);
    const list = await shortlist(["nurse"], { formula: { ...FORMULA, minShortlist: 100 }, fillPool: 0 });
    assert.equal(list.stats.toFill, 93);
    assert.equal(list.fill.length, 34, "every other open job");
    assert.equal(names.get(list.fill.at(-1)!.job_id), "noad");
  });

  it("offers nothing when both routes fill the minimum", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"], { formula: { ...FORMULA, minShortlist: 7 } });
    assert.equal(list.stats.toFill, 0);
    assert.deepEqual(list.fill, []);
  });
});
