import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { loadShortlist, type Shortlist, type ShortlistArgs } from "../shortlist.js";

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

// percentile_cont: linear between the two nearest values.
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low]! + (sorted[Math.min(low + 1, sorted.length - 1)]! - sorted[low]!) * (at - low);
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
  const FORMULA = { margin: 0.05, floor: 0.75, resumePct: 10, topN: 3 };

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

  it("takes every job within the margin of each role's best title, placing its title between the cutoff and the best", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"]);
    close(list.stats.roles[0]!.best, 0.95, "best");
    close(list.stats.roles[0]!.cutoff, 0.9, "cutoff");
    const jobs = byName(list);
    assert.ok(jobs.get("n1")!.by_title && jobs.get("n3")!.by_title && jobs.get("m2")!.by_title);
    assert.ok(!jobs.has("n4"), "just under the cutoff");
    close(jobs.get("n1")!.title_fit, 1);
    close(jobs.get("n2")!.title_fit, 0.5);
    close(jobs.get("n3")!.title_fit, 0.01);
    close(jobs.get("m2")!.title_fit, 0.2);
    assert.equal(jobs.get("n1")!.matched_title, "nurse");
  });

  it("adds the user's top resume percent of jobs by their ad, at most topN, whatever their title, with a titleFit of 0", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"]);
    assert.equal(list.stats.ads, 40);
    assert.equal(list.stats.resumePlaces, 3, "10% of 40 is 4, capped at 3");
    const jobs = byName(list);
    for (const name of ["r1", "r2", "r3"]) {
      assert.ok(jobs.get(name)!.by_resume && !jobs.get(name)!.by_title, name);
      assert.equal(jobs.get(name)!.title_fit, 0, name);
      assert.equal(jobs.get(name)!.matched_title, "nurse", `${name}: the role nearest its title`);
    }
    assert.ok(!jobs.has("r4"));
    assert.deepEqual([...jobs.keys()].sort(), ["m2", "n1", "n2", "n3", "r1", "r2", "r3"]);

    const fewer = await shortlist(["nurse"], { formula: { ...FORMULA, resumePct: 2 } });
    assert.equal(fewer.stats.resumePlaces, 1, "2% of 40, rounded up");
  });

  it("places each ad between the user's 10th and 99th percentiles, a job with no ad at the median", async () => {
    const resume = await fortyJobs();
    await job("noad", title({ nurse: 0.94, midwife: 0.564 }), null);
    const list = await shortlist(["nurse"]);
    const [low, mid, high] = [percentile(resume, 0.1), percentile(resume, 0.5), percentile(resume, 0.99)];
    close(list.stats.low, low, "low");
    close(list.stats.mid, mid, "mid");
    close(list.stats.high, high, "high");
    assert.equal(list.stats.pooled, false);
    const jobs = byName(list);
    close(jobs.get("n1")!.resume_fit, (0.5 - low) / (high - low));
    close(jobs.get("r1")!.resume_fit, 1, "above the 99th percentile");
    close(jobs.get("noad")!.resume_fit, (mid - low) / (high - low));
    close(jobs.get("noad")!.title_fit, 0.8);
  });

  it("gives a job below the 10th percentile a resumeFit of 0", async () => {
    await fortyJobs();
    await job("far", title({ nurse: 0.93, midwife: 0.558 }), { [USER_PROFILE]: 0 });
    close(byName(await shortlist(["nurse"])).get("far")!.resume_fit, 0);
  });

  it("takes the union of the roles' jobs, each job's titleFit its best across them and its title that role", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse", "midwife"]);
    close(list.stats.roles[1]!.best, 0.86);
    close(list.stats.roles[1]!.cutoff, 0.81);
    const jobs = byName(list);
    assert.ok(jobs.has("m1") && jobs.has("n1"));
    close(jobs.get("m1")!.title_fit, 1);
    assert.equal(jobs.get("m1")!.matched_title, "midwife");
    close(jobs.get("m2")!.title_fit, 0.8, "midwife's 0.8 over nurse's 0.2");
    assert.equal(jobs.get("m2")!.matched_title, "midwife");
  });

  it("gives a role whose best title is under the floor no title matches, the resume route still working", async () => {
    await fortyJobs();
    const list = await shortlist(["astronaut"]);
    close(list.stats.roles[0]!.best, 0.3);
    close(list.stats.roles[0]!.cutoff, 0.75);
    assert.deepEqual(list.jobs.map((j) => names.get(j.job_id)).sort(), ["r1", "r2", "r3"]);
    assert.ok(list.jobs.every((j) => j.title_fit === 0 && !j.by_title));
  });

  it("gives a role's floor as its cutoff when the best is less than the margin above it", async () => {
    await fortyJobs();
    await q("delete from jobs where id = any($1)", [[ids.get("m1"), ids.get("m2")]]);
    await job("mw", title({ midwife: 0.78 }), { [USER_PROFILE]: 0.3 });
    const list = await shortlist(["midwife"]);
    close(list.stats.roles[0]!.cutoff, 0.75, "the floor, above 0.78 - 0.05");
    close(byName(list).get("mw")!.title_fit, 1);
  });

  it("gives every job at a role's cutoff a titleFit of 1 when its best is within 0.01 of the cutoff", async () => {
    await fortyJobs();
    await q("delete from jobs where id = any($1)", [[ids.get("m1"), ids.get("m2")]]);
    await job("mw1", title({ midwife: 0.758 }), { [USER_PROFILE]: 0.3 });
    await job("mw2", title({ midwife: 0.752 }), { [USER_PROFILE]: 0.3 });
    const list = await shortlist(["midwife"]);
    close(list.stats.roles[0]!.best, 0.758);
    const jobs = byName(list);
    close(jobs.get("mw1")!.title_fit, 1);
    close(jobs.get("mw2")!.title_fit, 1);
  });

  it("works with no roles, the resume route alone", async () => {
    await fortyJobs();
    const list = await shortlist([]);
    assert.deepEqual(list.stats.roles, []);
    assert.equal(list.jobs.length, 3);
    assert.ok(list.jobs.every((j) => j.by_resume && j.matched_title === null));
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
    await job("facts", title({ nurse: 0.95, midwife: 0.57 }), null, { seniority: "senior" });
    assert.deepEqual(byName(await shortlist(["nurse"])).get("facts")!.facts, { seniority: "senior" });
  });

  it("takes the percentiles across every user's profile when fewer than 30 jobs have ads", async () => {
    const pairs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const [mine, theirs] = [0.3 + i * 0.02, 0.6 + i * 0.03];
      await job(`j${i}`, title({ nurse: 0.9 - i * 0.001 }), { [USER_PROFILE]: mine, [OTHER_PROFILE]: theirs });
      pairs.push(mine, theirs);
    }
    const list = await shortlist(["nurse"]);
    assert.equal(list.stats.ads, 10);
    assert.equal(list.stats.pooled, true);
    close(list.stats.low, percentile(pairs, 0.1));
    close(list.stats.mid, percentile(pairs, 0.5));
    close(list.stats.high, percentile(pairs, 0.99));
  });

  it("gives every job a resumeFit of 0.5 when the percentiles are within 0.005", async () => {
    for (let i = 0; i < 35; i++) await job(`j${i}`, title({ nurse: 0.9 - i * 0.001 }), { [USER_PROFILE]: 0.5 + (i % 2) * 0.001 });
    const list = await shortlist(["nurse"]);
    assert.ok(list.jobs.length > 0);
    assert.ok(list.jobs.every((j) => j.resume_fit === 0.5));
  });

  it("without the profile's embedding, takes no job by its ad and places every job at the median", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse"], { useProfile: false });
    assert.equal(list.stats.ads, 0);
    assert.equal(list.stats.pooled, true);
    const jobs = byName(list);
    assert.ok(!jobs.has("r1"));
    const fit = (list.stats.mid! - list.stats.low!) / (list.stats.high! - list.stats.low!);
    for (const j of list.jobs) close(j.resume_fit, fit);
  });

  it("gives a role with no embedding no best or cutoff, and no title matches", async () => {
    await fortyJobs();
    const list = await shortlist(["nurse", "chef"]);
    assert.deepEqual(list.stats.roles[1], { title: "chef", best: null, cutoff: null });
    assert.ok(byName(list).has("n1"));
  });
});
