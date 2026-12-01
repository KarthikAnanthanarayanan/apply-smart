import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isOnDemand, runOnDemand, withGeminiSlot } from "../gate.js";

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

const background = <T>(request: () => Promise<T>) => withGeminiSlot(request);
const onDemand = <T>(request: () => Promise<T>) =>
  runOnDemand(() => withGeminiSlot(request));

// The limits are MAX_IN_FLIGHT = 3, of which RESERVED_FOR_ON_DEMAND = 1.
describe("withGeminiSlot", () => {
  it("keeps a slot free for on-demand requests", async () => {
    const log: string[] = [];
    const bg1 = pending(log, "bg1");
    const bg2 = pending(log, "bg2");
    const bg3 = pending(log, "bg3");
    const user = pending(log, "user");

    const runs = [
      background(bg1.request),
      background(bg2.request),
      background(bg3.request),
      onDemand(user.request),
    ];
    await tick();
    assert.deepEqual(log, ["start bg1", "start bg2", "start user"]);

    user.finish();
    bg1.finish();
    await tick();
    assert.deepEqual(log, [
      "start bg1",
      "start bg2",
      "start user",
      "start bg3",
    ]);
    bg2.finish();
    bg3.finish();
    await Promise.all(runs);
  });

  it("serves a waiting on-demand request before an earlier waiting background one", async () => {
    const log: string[] = [];
    const bg1 = pending(log, "bg1");
    const bg2 = pending(log, "bg2");
    const user1 = pending(log, "user1");
    const bg3 = pending(log, "bg3");
    const user2 = pending(log, "user2");

    const runs = [
      background(bg1.request),
      background(bg2.request),
      onDemand(user1.request),
      background(bg3.request),
      onDemand(user2.request),
    ];
    await tick();
    bg1.finish();
    await tick();
    assert.deepEqual(log, [
      "start bg1",
      "start bg2",
      "start user1",
      "start user2",
    ]);
    user1.finish();
    user2.finish();
    await tick();
    bg2.finish();
    bg3.finish();
    await Promise.all(runs);
    assert.deepEqual(log, [
      "start bg1",
      "start bg2",
      "start user1",
      "start user2",
      "start bg3",
    ]);
  });

  it("frees the slot when a request fails", async () => {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        background(() => Promise.reject(new Error("boom"))),
        /boom/,
      );
    }
    assert.equal(await background(async () => "ok"), "ok");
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
