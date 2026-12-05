import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import "../../../../database/env.js";
import { listenForScoring, notifyScoring, readScoringEvent, scoreAndTell, type ScoringEvent } from "../scoringEvents.js";
import type { RunEvent } from "../scoreMatches.js";

const { DATABASE_URL } = process.env;
const RUN = { userId: "u1", runId: "job-1" };

function telling(score: (onEvent: (event: RunEvent) => Promise<void>) => Promise<{ errors: string[] }>) {
  const told: ScoringEvent[] = [];
  return {
    told,
    deps: {
      score: async (_userId: string, onEvent: (event: RunEvent) => Promise<void>) => ({
        outcome: "scored" as const,
        stats: null,
        ...(await score(onEvent)),
      }),
      notify: async (event: ScoringEvent) => void told.push(event),
    },
  };
}

describe("scoreAndTell", () => {
  it("tells each step of the run, then done", async () => {
    const { told, deps } = telling(async (onEvent) => {
      await onEvent({ kind: "progress", scored: 0, total: 9, found: 0 });
      await onEvent({ kind: "saved", jobIds: ["a"] });
      return { errors: [] };
    });
    await scoreAndTell({ ...RUN, lastAttempt: false }, deps);
    assert.deepEqual(
      told.map((event) => event.kind),
      ["progress", "saved", "done"],
    );
    assert.ok(told.every((event) => event.userId === "u1" && event.runId === "job-1"));
  });

  it("throws a failed run for pg-boss to try again, telling failed only on its last attempt", async () => {
    for (const lastAttempt of [false, true]) {
      const { told, deps } = telling(async () => ({ errors: ["scoring failed: statement timeout"] }));
      await assert.rejects(scoreAndTell({ ...RUN, lastAttempt }, deps), /statement timeout/);
      assert.deepEqual(
        told.map((event) => event.kind),
        lastAttempt ? ["failed"] : [],
      );
    }
    const { told, deps } = telling(async () => {
      throw new Error("profile load failed");
    });
    await assert.rejects(scoreAndTell({ ...RUN, lastAttempt: true }, deps), /profile load failed/);
    assert.deepEqual(told, [{ ...RUN, kind: "failed" }]);
  });
});

describe("notifyScoring", () => {
  it("sends nothing too long for NOTIFY, and never throws", async () => {
    const sent: string[] = [];
    await notifyScoring({ ...RUN, kind: "saved", jobIds: Array.from({ length: 100 }, () => randomUUID()) }, async (p) => void sent.push(p));
    assert.equal(sent.length, 1, "a batch of 100 fits");
    await notifyScoring({ ...RUN, kind: "saved", jobIds: Array.from({ length: 300 }, () => randomUUID()) }, async (p) => void sent.push(p));
    assert.equal(sent.length, 1);
    await notifyScoring({ ...RUN, kind: "done" }, async () => {
      throw new Error("connection lost");
    });
  });

  it("reads only events", () => {
    assert.deepEqual(readScoringEvent(JSON.stringify({ ...RUN, kind: "done" })), { ...RUN, kind: "done" });
    for (const payload of [undefined, "", "not json", "{}", JSON.stringify({ userId: "u1" })])
      assert.equal(readScoringEvent(payload), null);
  });
});

describe("listenForScoring", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("hears the events the worker sends through Postgres, in order", async () => {
    const runId = randomUUID();
    const heard: ScoringEvent[] = [];
    const listener = listenForScoring((event) => event.runId === runId && heard.push(event));
    try {
      await listener.ready;
      const events: ScoringEvent[] = [
        { userId: "u1", runId, kind: "progress", scored: 0, total: 9, found: 0 },
        { userId: "u1", runId, kind: "saved", jobIds: [randomUUID()] },
        { userId: "u1", runId, kind: "done" },
      ];
      for (const event of events) await notifyScoring(event);
      for (let i = 0; i < 50 && heard.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(heard, events);
    } finally {
      await listener.stop();
    }
  });
});
