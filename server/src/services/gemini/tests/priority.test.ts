import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGeminiGate, isOnDemand, runOnDemand } from "../priority.js";

// A request that stays in flight until finish() is called.
function pending(log: string[], name: string) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  return {
    request: async () => {
      log.push(`start ${name}`);
      await done;
    },
    finish: () => finish(),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("createGeminiGate", () => {
  it("keeps a slot free for on-demand requests", async () => {
    const gate = createGeminiGate(2, 1);
    const log: string[] = [];
    const bg1 = pending(log, "bg1");
    const bg2 = pending(log, "bg2");
    const user = pending(log, "user");

    const runs = [gate.run(false, bg1.request), gate.run(false, bg2.request), gate.run(true, user.request)];
    await tick();
    assert.deepEqual(log, ["start bg1", "start user"]);

    user.finish();
    bg1.finish();
    await tick();
    assert.deepEqual(log, ["start bg1", "start user", "start bg2"]);
    bg2.finish();
    await Promise.all(runs);
  });

  it("serves a waiting on-demand request before an earlier waiting background one", async () => {
    const gate = createGeminiGate(1, 0);
    const log: string[] = [];
    const first = pending(log, "first");
    const bg = pending(log, "bg");
    const user = pending(log, "user");

    const runs = [gate.run(false, first.request), gate.run(false, bg.request), gate.run(true, user.request)];
    await tick();
    first.finish();
    await tick();
    assert.deepEqual(log, ["start first", "start user"]);
    user.finish();
    await tick();
    bg.finish();
    await Promise.all(runs);
    assert.deepEqual(log, ["start first", "start user", "start bg"]);
  });

  it("frees the slot when a request fails", async () => {
    const gate = createGeminiGate(1, 0);
    await assert.rejects(gate.run(false, () => Promise.reject(new Error("boom"))), /boom/);
    assert.equal(await gate.run(false, async () => "ok"), "ok");
  });
});

describe("runOnDemand", () => {
  it("marks work inside it, and across awaits, as on-demand", async () => {
    assert.equal(isOnDemand(), false);
    await runOnDemand(async () => {
      await tick();
      assert.equal(isOnDemand(), true);
    });
    assert.equal(isOnDemand(), false);
  });
});
