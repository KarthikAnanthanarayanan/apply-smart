import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { loadProfile, loadProfileForScoring, loadScorableUsers } from "../../../../database/queries/profiles.js";
import { supabase } from "../../../../database/client.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import { candidateFacts } from "../factChecks.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { fillMissingSummaries, prepareScoring, preparingDeps, roleSummaries, saveUserRoles, type UserRole } from "../userRoles.js";

const { DATABASE_URL } = process.env;
const NOW = new Date("2026-12-04T00:00:00.000Z");

const RESUME: ResumeProfile = {
  summary: "Graduate nurse.",
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Registered Nurse"],
  skills: ["AHPRA registration"],
  experience: [],
  education: [],
  projects: [],
};
const PROFILE = {
  wanted_roles: ["Registered Nurse", "Midwife", "registered  nurse"],
  level: "entry" as const,
  education: [{ qualification: "Bachelor of Nursing", institution: "Deakin University", graduation_year: 2025, completed: true }],
  experience: [],
  projects: [],
};
const DETAILS = profileDetails(PROFILE, RESUME);
const HASH = profileHash(profileText(DETAILS));
const NURSE = "Role: registered nurse. Field: health. Level: junior.";
const MIDWIFE = "Role: midwife. Field: health. Level: junior.";

describe("roleSummaries", () => {
  it("is each role's summary in the user's order, at their grade; a role written twice has one", () => {
    assert.deepEqual(roleSummaries(PROFILE.wanted_roles, candidateFacts(DETAILS, NOW)), [NURSE, MIDWIFE, NURSE]);
  });

  it("grades a senior by every role they want: one leading a team makes each summary a lead's", () => {
    const senior = candidateFacts({ ...DETAILS, level: "senior", years_experience: 12 }, NOW);
    assert.deepEqual(
      roleSummaries(["Electrician", "Lead Electrician"], senior).map((summary) => summary.match(/Level: (\w+)/)![1]),
      ["lead", "lead"],
    );
  });
});

describe("prepareScoring", () => {
  // Embedding and database stand-ins: known summaries are in role_summaries already.
  function fakes(known: string[] = [], over: Partial<typeof preparingDeps> = {}) {
    const calls = {
      summaries: [] as string[][],
      titles: [] as string[][],
      profiles: [] as string[],
      hashes: [] as string[],
      saved: [] as UserRole[][],
    };
    const deps: typeof preparingDeps = {
      loadLatestResumeProfile: async () => RESUME,
      embedRoleSummaries: async (summaries) => {
        calls.summaries.push(summaries);
        return { embedded: summaries.length, errors: [], quotaReached: false, stored: new Set([...known, ...summaries]) };
      },
      embedTitles: async (titles) => {
        calls.titles.push(titles);
        return { embedded: titles.length, errors: [], quotaReached: false, stored: new Set(titles) };
      },
      embedProfile: async (text) => {
        calls.profiles.push(text);
        return "[0.1]";
      },
      saveProfileEmbedding: async (_userId, _embedding, hash) => void calls.hashes.push(hash),
      saveUserRoles: async (_userId, roles) => void calls.saved.push(roles),
      ...over,
    };
    return { deps, calls };
  }

  it("saves the roles as the user wrote them, in their order, each with its summary, embedding what's new", async () => {
    const { deps, calls } = fakes();
    const result = await prepareScoring("u1", PROFILE, null, deps, NOW);
    assert.deepEqual(result, { changed: true, errors: [] });
    assert.deepEqual(calls.summaries, [[NURSE, MIDWIFE, NURSE]]);
    assert.deepEqual(calls.titles, [["registered nurse", "midwife", "registered nurse"]]);
    assert.deepEqual(calls.saved, [
      [
        { title: "Registered Nurse", summary: NURSE },
        { title: "Midwife", summary: MIDWIFE },
        { title: "registered  nurse", summary: NURSE },
      ],
    ]);
    assert.equal(calls.profiles.length, 1, "the profile's text is embedded");
    assert.deepEqual(calls.hashes, [HASH]);
  });

  it("changes nothing a run sees when the summaries and the profile's text are as saved", async () => {
    const { deps, calls } = fakes();
    const saved = { wanted_roles: PROFILE.wanted_roles, role_summaries: [NURSE, MIDWIFE, NURSE], profile_hash: HASH };
    assert.deepEqual(await prepareScoring("u1", PROFILE, saved, deps, NOW), { changed: false, errors: [] });
    assert.deepEqual(calls.profiles, []);
  });

  it("saves a role whose summary couldn't be embedded without one, and says so", async () => {
    const { deps, calls } = fakes([NURSE], {
      embedRoleSummaries: async () => ({ embedded: 0, errors: ["quota"], quotaReached: true, stored: new Set([NURSE]) }),
    });
    const result = await prepareScoring("u1", PROFILE, null, deps, NOW);
    assert.deepEqual(result.errors, ["embedding their role summaries failed: quota"]);
    assert.deepEqual(
      calls.saved[0]!.map((role) => role.summary),
      [NURSE, null, NURSE],
    );
  });

  it("saves a role whose title couldn't be embedded without a summary, and says so", async () => {
    const { deps, calls } = fakes([], {
      embedTitles: async () => ({ embedded: 0, errors: ["quota"], quotaReached: true, stored: new Set(["midwife"]) }),
    });
    const result = await prepareScoring("u1", PROFILE, null, deps, NOW);
    assert.deepEqual(result.errors, ["embedding their role titles failed: quota"]);
    assert.deepEqual(
      calls.saved[0]!.map((role) => role.summary),
      [null, MIDWIFE, null],
    );
  });

  it("keeps the saved profile embedding when a new one can't be made, and says so", async () => {
    const { deps, calls } = fakes([], {
      embedProfile: async () => {
        throw new Error("Gemini is down");
      },
    });
    const saved = { wanted_roles: PROFILE.wanted_roles, role_summaries: [NURSE, MIDWIFE, NURSE], profile_hash: "older" };
    const result = await prepareScoring("u1", PROFILE, saved, deps, NOW);
    assert.deepEqual(result, { changed: false, errors: ["embedding their profile failed: Gemini is down"] });
    assert.deepEqual(calls.hashes, []);
  });
});

describe("fillMissingSummaries", () => {
  it("works out the summaries of each user missing one, and passes over a user with no confirmed profile", async () => {
    const saved: string[] = [];
    const deps = {
      ...preparingDeps,
      loadLatestResumeProfile: async () => RESUME,
      embedRoleSummaries: async (summaries: string[]) => ({ embedded: 0, errors: [], quotaReached: false, stored: new Set(summaries) }),
      embedTitles: async (titles: string[]) => ({ embedded: 0, errors: [], quotaReached: false, stored: new Set(titles) }),
      embedProfile: async () => "[0.1]",
      saveProfileEmbedding: async () => {},
      saveUserRoles: async (userId: string) => void saved.push(userId),
    };
    const profiles: Record<string, unknown> = { a: { ...PROFILE, role_summaries: [null, null, null], profile_hash: HASH }, b: null };
    const result = await fillMissingSummaries(
      async () => ["a", "b"],
      async (userId) => profiles[userId],
      deps,
    );
    assert.deepEqual(result, { users: 2, errors: [] });
    assert.deepEqual(saved, ["a"]);
  });
});

// Against the database: saving inside a transaction that's rolled back; loading through the Data API, with a user
// committed for it and deleted after.
describe("user_role_summaries", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const run = user.slice(0, 8);
  const summaries = ["a", "b", "c"].map((s) => `Role: test ${s} ${run}.`);
  const rows = async () =>
    (
      await client.query<{ role_title: string; position: number; summary: string | null }>(
        "select role_title, position, summary from user_role_summaries where user_id = $1 order by position",
        [user],
      )
    ).rows;

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'mid')", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("saves the roles in order, drops a removed one and moves the rest, in one statement", async () => {
    await client.query("begin");
    try {
      const vector = `[${Array.from({ length: 128 }, () => 0.1).join(",")}]`;
      for (const summary of summaries) await client.query("insert into role_summaries values ($1, $2)", [summary, vector]);
      await saveUserRoles(client, user, [
        { title: "Nurse", summary: summaries[0]! },
        { title: "Midwife", summary: summaries[1]! },
        { title: "Carer", summary: null },
      ]);
      assert.deepEqual(await rows(), [
        { role_title: "Nurse", position: 0, summary: summaries[0] },
        { role_title: "Midwife", position: 1, summary: summaries[1] },
        { role_title: "Carer", position: 2, summary: null },
      ]);
      await saveUserRoles(client, user, [
        { title: "Carer", summary: summaries[2]! },
        { title: "Nurse", summary: summaries[0]! },
      ]);
      assert.deepEqual(await rows(), [
        { role_title: "Carer", position: 0, summary: summaries[2] },
        { role_title: "Nurse", position: 1, summary: summaries[0] },
      ]);
      await client.query("savepoint unknown");
      await assert.rejects(saveUserRoles(client, user, [{ title: "Chef", summary: "Role: never embedded." }]), /foreign key/);
      await client.query("rollback to savepoint unknown");
    } finally {
      await client.query("rollback");
    }
  });

  it("is where the profile loaders read the roles from, in the user's order", async () => {
    await saveUserRoles(client, user, [
      { title: "Midwife", summary: null },
      { title: "Nurse", summary: null },
    ]);
    const profile = (await loadProfile(user)) as { wanted_roles: string[]; role_summaries: unknown[] };
    assert.deepEqual(profile.wanted_roles, ["Midwife", "Nurse"]);
    assert.deepEqual(profile.role_summaries, [null, null]);
    assert.equal(((await loadProfileForScoring(user)) as { wanted_roles: string[] }).wanted_roles.length, 2);
    assert.ok(
      (await loadScorableUsers()).some((row) => row.id === user),
      "a user with a level and roles is scored",
    );
    await saveUserRoles(client, user, []);
    assert.deepEqual(((await loadProfile(user)) as { wanted_roles: string[] }).wanted_roles, []);
    assert.ok(!(await loadScorableUsers()).some((row) => row.id === user), "nor one without roles");
  });

  it("replaced profiles.wanted_roles and settings", async () => {
    const { rows: columns } = await client.query(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'profiles'",
    );
    assert.ok(!columns.some((row) => row.column_name === "wanted_roles"));
    const { rows: tables } = await client.query("select to_regclass('public.settings') as settings");
    assert.equal(tables[0].settings, null);
    const { error } = await supabase.from("user_role_summaries").select("user_id").limit(1);
    assert.equal(error, null);
  });
});
