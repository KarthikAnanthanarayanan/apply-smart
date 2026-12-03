import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isOnDemand, MAX_IN_FLIGHT, RESERVED_FOR_ON_DEMAND, runOnDemand, withGeminiSlot } from "../gate.js";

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
const onDemand = <T>(request: () => Promise<T>) => runOnDemand(() => withGeminiSlot(request));

const BACKGROUND = MAX_IN_FLIGHT - RESERVED_FOR_ON_DEMAND;
const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

describe("withGeminiSlot", () => {
  it("keeps slots free for on-demand requests", async () => {
    const log: string[] = [];
    const bgs = names("bg", BACKGROUND + 1).map((name) => pending(log, name));
    const user = pending(log, "user");

    const runs = [...bgs.map((bg) => background(bg.request)), onDemand(user.request)];
    await tick();
    assert.deepEqual(log, [...names("start bg", BACKGROUND), "start user"]);

    user.finish();
    bgs[0]!.finish();
    await tick();
    assert.deepEqual(log, [...names("start bg", BACKGROUND), "start user", `start bg${BACKGROUND}`]);
    for (const bg of bgs) bg.finish();
    await Promise.all(runs);
  });

  it("serves a waiting on-demand request before an earlier waiting background one", async () => {
    const log: string[] = [];
    const bgs = names("bg", BACKGROUND).map((name) => pending(log, name));
    const users = names("user", RESERVED_FOR_ON_DEMAND).map((name) => pending(log, name));
    const waitingBg = pending(log, "waiting bg");
    const lastUser = pending(log, "last user");

    const runs = [
      ...bgs.map((bg) => background(bg.request)),
      ...users.map((user) => onDemand(user.request)),
      background(waitingBg.request),
      onDemand(lastUser.request),
    ];
    await tick();
    const started = [...names("start bg", BACKGROUND), ...names("start user", RESERVED_FOR_ON_DEMAND)];
    assert.deepEqual(log, started);
    bgs[0]!.finish();
    await tick();
    assert.deepEqual(log, [...started, "start last user"]);
    for (const user of [...users, lastUser]) user.finish();
    await tick();
    for (const bg of bgs) bg.finish();
    waitingBg.finish();
    await Promise.all(runs);
    assert.deepEqual(log, [...started, "start last user", "start waiting bg"]);
  });

  it("frees the slot when a request fails", async () => {
    for (let i = 0; i < MAX_IN_FLIGHT; i++) {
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
