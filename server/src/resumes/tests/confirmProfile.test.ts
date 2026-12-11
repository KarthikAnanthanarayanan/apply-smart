import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { validationMessage } from "../../shared/errors.js";
import { confirmProfile, type ScoringQueue } from "../confirmProfile.js";
import { ConfirmedProfileSchema } from "../profile.js";

const { DATABASE_URL } = process.env;

describe("ConfirmedProfileSchema messages", () => {
  const messages = (input: unknown) => ConfirmedProfileSchema.safeParse(input).error!.issues.map((i) => i.message);

  it("names the field in every message", () => {
    assert.deepEqual(messages([1, 2]), ["The body must be a JSON object."]);
    assert.deepEqual(messages({ wanted_roles: [], level: "boss" }), [
      "Choose at least 1 wanted role.",
      "level must be one of entry, mid, senior.",
    ]);
    assert.deepEqual(messages({ wanted_roles: "Nurse", level: "mid" }), ["wanted_roles must be a list of roles."]);
  });
});

// Against the database, each test with a user of its own, Gemini's embeddings stubbed.
describe("confirmProfile", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const users: string[] = [];
  const realFetch = globalThis.fetch;
  const PARSED = {
    education: [{ qualification: "Bachelor of Accounting", institution: "UTS", graduation_year: 2021, completed: true }],
    experience: [
      { title: "Graduate Accountant", company: "Hartley & Co", start: "2021-02", end: "2022-01", highlights: ["Prepared statements"] },
    ],
    projects: [],
  };
  const ACCOUNTANT = { wanted_roles: ["Accountant"], level: "mid" as const, ...PARSED };
  const { education: _e, experience: _x, projects: _p, ...WITHOUT_DETAILS } = ACCOUNTANT;

  before(() => client.connect());
  beforeEach(() => {
    // Every text embedded as the same unit vector.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
      const { requests } = JSON.parse(String(init!.body)) as { requests: unknown[] };
      return Response.json({ embeddings: requests.map(() => ({ values: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)) })) });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(async () => {
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    await client.end();
  });

  // A user with a parsed resume, and confirm, which records the runs it queues. lastRunFailed: their newest run failed.
  const newUser = async (lastRunFailed = false) => {
    const user = randomUUID();
    users.push(user);
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    const resume = { summary: "Accountant.", level: "mid", years_experience: 1, suggested_roles: ["Accountant"], skills: [], ...PARSED };
    await client.query(
      `insert into resumes (user_id, file_path, file_hash, parse_status, gemini_profile) values ($1, $2, 'h', 'ready', $3)`,
      [user, `${user}/Resume.pdf`, resume],
    );
    const queued: string[] = [];
    const queue: ScoringQueue = { queue: async (userId) => void queued.push(userId), lastRunFailed: async () => lastRunFailed };
    return { queued, confirm: (body: unknown) => confirmProfile(queue, user, body), saved: () => profileOf(user) };
  };
  const profileOf = async (user: string) =>
    (await client.query("select wanted_roles, level, education, experience, projects from profiles where id = $1", [user])).rows[0];

  it("saves the details the user confirmed, or the newest parse's when the body leaves them out", async () => {
    const { confirm, saved } = await newUser();
    await confirm(WITHOUT_DETAILS);
    assert.deepEqual(await saved(), ACCOUNTANT);
    await confirm({ ...ACCOUNTANT, experience: [], projects: [] });
    assert.deepEqual(await saved(), { ...ACCOUNTANT, experience: [], projects: [] });
  });

  it("reads a level saved before there were three", async () => {
    const { confirm, saved } = await newUser();
    await confirm({ ...ACCOUNTANT, level: "junior" });
    assert.equal((await saved()).level, "entry");
    await confirm({ ...ACCOUNTANT, level: "executive" });
    assert.equal((await saved()).level, "senior");
  });

  // Without details: details read back from the database come with their keys in jsonb's order, which the comparison
  // with the confirmed ones counts as a change.
  const PLAIN = { ...ACCOUNTANT, education: [], experience: [], projects: [] };

  it("queues scoring on the user's first confirm, and nothing for the same profile again", async () => {
    const { confirm, queued } = await newUser();
    assert.deepEqual(await confirm(PLAIN), { ok: true, unmappedRoles: [], errors: [] });
    assert.equal(queued.length, 1);
    await confirm(PLAIN);
    assert.equal(queued.length, 1);
  });

  it("ignores a city or state an older client still sends: nothing queued", async () => {
    const { confirm, queued } = await newUser();
    await confirm(PLAIN);
    await confirm({ ...PLAIN, city: "Parramatta", state: "VIC" });
    assert.equal(queued.length, 1);
  });

  it("queues scoring on a save with no change when the last run failed", async () => {
    const { confirm, queued } = await newUser(true);
    await confirm(PLAIN);
    await confirm(PLAIN);
    assert.equal(queued.length, 2);
  });

  it("queues one run for an added role, one for a removed one, and one when it's added back", async () => {
    const { confirm, queued } = await newUser();
    await confirm(PLAIN);
    await confirm({ ...PLAIN, wanted_roles: ["Accountant", "Bookkeeper"] });
    await confirm(PLAIN);
    await confirm({ ...PLAIN, wanted_roles: ["Accountant", "Bookkeeper"] });
    assert.equal(queued.length, 4);
  });

  it("queues a run when the experience, education, projects or level changes", async () => {
    const { confirm, queued } = await newUser();
    await confirm(ACCOUNTANT);
    for (const edited of [
      { ...ACCOUNTANT, experience: [{ ...PARSED.experience[0]!, highlights: ["Prepared statements", "Ran payroll"] }] },
      { ...ACCOUNTANT, education: [{ ...PARSED.education[0]!, qualification: "Master of Accounting" }] },
      { ...ACCOUNTANT, education: [] },
      { ...ACCOUNTANT, projects: [{ name: "Budget app", description: "A household budget tracker", tools: ["Excel"] }] },
      { ...ACCOUNTANT, level: "senior" as const },
    ]) {
      const before = queued.length;
      await confirm(edited);
      assert.equal(queued.length, before + 1, JSON.stringify(edited));
    }
  });

  it("passes on what couldn't be embedded, and still queues the run", async () => {
    const { confirm, queued } = await newUser();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes(":batchEmbedContents") ? new Response("{}", { status: 500 }) : realFetch(input, init)) as typeof fetch;
    const result = await confirm({ ...ACCOUNTANT, wanted_roles: [`Accountant ${randomUUID()}`] });
    assert.ok(result.ok && result.errors.length > 0);
    assert.equal(queued.length, 1);
  });
});

describe("ConfirmedProfileSchema text", () => {
  const confirm = (overrides: object) => ConfirmedProfileSchema.safeParse({ wanted_roles: ["Nurse"], level: "mid", ...overrides });

  it("refuses NUL, other control characters and broken unicode, which the database can't store", () => {
    for (const bad of [{ wanted_roles: ["Nur\u0000se"] }, { wanted_roles: ["Nur\u0007se"] }, { wanted_roles: ["Nurse \ud800"] }]) {
      const parsed = confirm(bad);
      assert.equal(parsed.success, false, JSON.stringify(bad));
      assert.match(validationMessage(parsed.error!), /control characters/);
    }
  });

  it("keeps a role to one line and 100 characters", () => {
    assert.deepEqual(confirm({ wanted_roles: ["Nurse\tICU"] }).data?.wanted_roles, ["Nurse ICU"]);
    assert.equal(confirm({ wanted_roles: ["x".repeat(101)] }).success, false);
    assert.equal(confirm({ wanted_roles: ["Café manager 👩‍🍳"] }).success, true);
  });
});
