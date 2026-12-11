import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../database/env.js";
import pg from "pg";
import { closeDatabasePool } from "../../shared/database.js";
import { listenForScoring, scoreAndTell, type ScoringEvent } from "../scoringEvents.js";

const { DATABASE_URL } = process.env;

describe("scoring events", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const runId = randomUUID();
  const heard: ScoringEvent[] = [];
  let listener: ReturnType<typeof listenForScoring>;
  const notify = (payload: string) => client.query("select pg_notify('scoring', $1)", [payload]);
  // What's been heard by the time the events sent so far arrive.
  const heardSoFar = async (count: number) => {
    for (let i = 0; i < 50 && heard.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    return heard.splice(0);
  };

  before(async () => {
    await client.connect();
    listener = listenForScoring((event) => event.runId === runId && heard.push(event));
    await listener.ready;
  });

  after(async () => {
    await listener.stop();
    await client.end();
    await closeDatabasePool();
  });

  it("hears the events sent through Postgres, in order, and nothing that isn't one", async () => {
    for (const payload of ["", "not json", "null", "{}", JSON.stringify({ userId: "u1", runId })]) await notify(payload);
    const events: ScoringEvent[] = [
      { userId: "u1", runId, kind: "progress", scored: 0, total: 9, found: 0 },
      { userId: "u1", runId, kind: "saved", jobIds: [randomUUID()] },
      { userId: "u1", runId, kind: "done" },
    ];
    for (const event of events) await notify(JSON.stringify(event));
    assert.deepEqual(await heardSoFar(3), events);
  });

  it("tells a run's end: done when it worked, and failed on its last attempt, throwing for pg-boss to try again", async () => {
    const user = randomUUID(); // without a confirmed profile: nothing to score
    await scoreAndTell({ userId: user, runId, lastAttempt: false });
    assert.deepEqual(await heardSoFar(1), [{ userId: user, runId, kind: "done" }]);
    for (const lastAttempt of [false, true]) {
      await assert.rejects(scoreAndTell({ userId: "not a user id", runId, lastAttempt }));
      assert.deepEqual(await heardSoFar(lastAttempt ? 1 : 0), lastAttempt ? [{ userId: "not a user id", runId, kind: "failed" }] : []);
    }
  });
});
