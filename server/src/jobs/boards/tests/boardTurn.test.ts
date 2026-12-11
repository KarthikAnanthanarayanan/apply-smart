import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { syncConcurrency, withBoardTurn } from "../shared/boardTurn.js";
import { settings } from "../../../shared/env.js";

describe("syncConcurrency", () => {
  it("syncs as many of a board's companies at once as SYNC_OWN_HOST_CONCURRENCY says for boards with a host per company, at most SYNC_CONCURRENCY_MAX", () => {
    const max = settings.syncConcurrencyMax;
    settings.syncConcurrencyMax = null;
    assert.equal(syncConcurrency("workday"), 5);
    assert.equal(syncConcurrency("greenhouse"), 1);
    settings.syncConcurrencyMax = 2;
    assert.equal(syncConcurrency("workday"), 2);
    assert.equal(syncConcurrency("greenhouse"), 1);
    settings.syncConcurrencyMax = max;
  });
});

describe("withBoardTurn", () => {
  it("runs no more of a board's companies at once than syncConcurrency", async () => {
    const max = settings.syncConcurrencyMax;
    settings.syncConcurrencyMax = 1;
    const events: string[] = [];
    await Promise.all([
      withBoardTurn("bamboohr", async () => {
        events.push("acme start");
        await new Promise((resolve) => setTimeout(resolve, 1_200)); // past the next start's 1s gap
        events.push("acme end");
      }),
      withBoardTurn("bamboohr", async () => events.push("other start")),
    ]);
    settings.syncConcurrencyMax = max;
    assert.deepEqual(events, ["acme start", "acme end", "other start"]);
  });

  it("goes on to the next run on a board when one fails", async () => {
    const failed = withBoardTurn("greenhouse", async () => {
      throw new Error("boom");
    });
    const next = withBoardTurn("greenhouse", async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });
});
