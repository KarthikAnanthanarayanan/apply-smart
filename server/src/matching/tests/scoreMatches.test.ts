import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { closeDatabasePool } from "../../shared/database.js";
import { scoreMatches, type RunEvent } from "../scoreMatches.js";
import type { ScoredState } from "../shortlist.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
const state = async () =>
  (await client.query<{ s: ScoredState | null }>("select scored_state as s from profiles where id = $1", [user])).rows[0]!.s;

// The events an incremental run tells.
async function told() {
  const events: RunEvent[] = [];
  await scoreMatches(user, { incremental: true, onEvent: (event) => events.push(event) });
  return events.length;
}

// Against the local database: a user committed for it, scored against every open job there, and deleted after with
// their matches.
describe("scoreMatches", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level, wanted_roles, role_summaries) values ($1, 'entry', '{}', '{}')", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
    await closeDatabasePool();
  });

  it("scores nothing without a confirmed profile", async () => {
    assert.equal((await scoreMatches(randomUUID())).outcome, "nothing to score");
    assert.equal((await scoreMatches(user)).outcome, "nothing to score", "a profile without roles");
  });

  it("scores every job, telling its start first, and leaves its key, read time and averages for the incremental runs", async () => {
    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [
      user,
      ["Registered Nurse", " midwife ", "registered nurse"],
      [null, null, null],
    ]);
    const events: RunEvent[] = [];
    const result = await scoreMatches(user, { onEvent: (event) => events.push(event) });
    assert.equal(result.outcome, "scored");
    assert.deepEqual(result.errors, []);
    assert.deepEqual(events[0], { kind: "progress", scored: 0, total: (events[0] as { total: number }).total, found: 0 });
    assert.equal(result.stats!.best.length, 2, "the roles normalised, without repeats");
    const saved = (await state())!;
    assert.equal(saved.at, result.stats!.at);
    assert.deepEqual([saved.resumeMean, saved.resumeSd], [result.stats!.resumeMean, result.stats!.resumeSd]);
  });

  it("grades only the changed jobs on an incremental run with the last full run's key, and every job when anything changed", async () => {
    // A full run tells its start and at least its first save; an incremental one with no job changed since only its start.
    const full = (await state())!;
    assert.equal(await told(), 1);
    assert.equal((await state())!.key, full.key);

    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [user, ["Midwife"], [null]]);
    assert.ok((await told()) >= 2);
    assert.notEqual((await state())!.key, full.key, "a full run, its new key saved");
  });
});

describe("scoreMatches and Gemini", () => {
  it("imports no embedding or Gemini code", () => {
    const source = readFileSync(new URL("../scoreMatches.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /ai\/(embeddings|llm)\//);
  });
});
