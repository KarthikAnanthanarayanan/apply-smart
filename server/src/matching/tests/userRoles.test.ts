import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { loadProfile, loadProfileForScoring, matchesStale } from "../../../../database/queries/profiles.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { prepareScoring } from "../userRoles.js";

const { DATABASE_URL } = process.env;
const PROFILE = {
  level: "entry" as const,
  education: [{ qualification: "Bachelor of Nursing", institution: "Deakin University", graduation_year: 2025, completed: true }],
  experience: [],
  projects: [],
};

// Gemini, answering each embedContent request with one embedding per text, and remembering the texts; or, failing,
// answering every one with an error. The database is still asked through fetch.
const realFetch = globalThis.fetch;
let asked: string[][] = [];
function gemini(failing = false) {
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
    if (failing) return Response.json({ error: { code: 400, message: "Gemini is down" } }, { status: 400 });
    const texts = (JSON.parse(String(init!.body)).requests as { content: { parts: { text: string }[] } }[]).map(
      (request) => request.content.parts[0]!.text,
    );
    asked.push(texts);
    return Response.json({ embeddings: texts.map(() => ({ values: Array.from({ length: 768 }, (_, k) => k / 768) })) });
  }) as typeof fetch;
}

// The user's saved roles, summaries and profile hash.
async function saved(client: pg.Client, user: string) {
  return (
    await client.query<{ wanted_roles: string[]; role_summaries: (string | null)[]; profile_hash: string | null }>(
      "select wanted_roles, role_summaries, profile_hash from profiles where id = $1",
      [user],
    )
  ).rows[0]!;
}

describe("prepareScoring", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const run = `t${user.replace(/-/g, "").slice(0, 10)}`; // in every role, so the summaries and titles are this test's own
  const profile = { ...PROFILE, wanted_roles: [`Registered Nurse ${run}`, `Midwife ${run}`, `registered  nurse ${run}`] };
  const hash = profileHash(profileText(profileDetails(profile, null)));

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'entry')", [user]);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.query("delete from role_summaries where summary like $1", [`%${run}%`]);
    await client.query("delete from title_embeddings where title like $1", [`%${run}%`]);
    await client.end();
  });

  it("saves the roles as the user wrote them, in their order, each with its summary at their level, embedding what's new", async () => {
    gemini();
    assert.deepEqual(await prepareScoring(user, profile, null, false), { changed: true, errors: [] });
    const { wanted_roles, role_summaries, profile_hash } = await saved(client, user);
    assert.deepEqual(wanted_roles, profile.wanted_roles);
    const [nurse, midwife] = role_summaries;
    assert.match(nurse!, new RegExp(`^Role: registered nurse ${run}\\..* Level: entry\\.$`), "entry, with no resume's years");
    assert.match(midwife!, new RegExp(`^Role: midwife ${run}\\.`));
    assert.deepEqual(role_summaries, [nurse, midwife, nurse], "a role written twice has one summary");
    assert.equal(profile_hash, hash);
    assert.deepEqual(asked.map((texts) => texts.length).sort(), [1, 2, 2], "two summaries, two titles and the profile's text, each once");
  });

  it("changes nothing a run sees when the summaries and the profile's text are as saved", async () => {
    gemini();
    assert.deepEqual(await prepareScoring(user, profile, await saved(client, user), false), { changed: false, errors: [] });
    assert.deepEqual(asked, []);
  });

  it("saves a role whose summary or title couldn't be embedded without one, keeps the profile's embedding, and says so", async () => {
    gemini(true);
    const roles = { ...profile, wanted_roles: [`Astronaut ${run}`] };
    const result = await prepareScoring(
      user,
      roles,
      { wanted_roles: roles.wanted_roles, role_summaries: [null], profile_hash: "older" },
      false,
    );
    assert.equal(result.changed, false);
    assert.deepEqual(result.errors.map((error) => error.split(" failed")[0]).sort(), [
      "embedding their profile",
      "embedding their role summaries",
      "embedding their role titles",
    ]);
    assert.deepEqual((await saved(client, user)).role_summaries, [null]);
    assert.equal((await saved(client, user)).profile_hash, hash);
  });
});

// Against the database: loading through the Data API, with a user committed for it and deleted after.
describe("profiles' roles", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'mid')", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("is where the profile loaders read the roles from, in the user's order", async () => {
    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [
      user,
      ["Midwife", "Nurse"],
      [null, null],
    ]);
    const profile = (await loadProfile(user)) as { wanted_roles: string[]; role_summaries: unknown[] };
    assert.deepEqual(profile.wanted_roles, ["Midwife", "Nurse"]);
    assert.deepEqual(profile.role_summaries, [null, null]);
    assert.equal(((await loadProfileForScoring(user)) as { wanted_roles: string[] }).wanted_roles.length, 2);
    assert.equal(await matchesStale(user), true, "a user with a level and roles, never scored, is scored");
    await client.query("update profiles set wanted_roles = '{}', role_summaries = '{}' where id = $1", [user]);
    assert.deepEqual(((await loadProfile(user)) as { wanted_roles: string[] }).wanted_roles, []);
    assert.equal(await matchesStale(user), false, "not one without roles");
  });

  it("live on the profile: no link table or settings table holds them", async () => {
    const { rows: tables } = await client.query(
      "select to_regclass('public.settings') as settings, to_regclass('public.user_role_summaries') as roles",
    );
    assert.deepEqual(tables[0], { settings: null, roles: null });
  });
});
