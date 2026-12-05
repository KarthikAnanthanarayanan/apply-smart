import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { FairLine, type Requester } from "../fairLine.js";

// Requests that finish only when the test says so, recording the order they started in.
function harness(maxInFlight: number, perWindow = 1_000, windowMs = 60_000) {
  const line = new FairLine(() => ({ maxInFlight, perWindow }), windowMs);
  const started: string[] = [];
  const finishers = new Map<string, () => void>();
  const send = (name: string, requester: Requester) =>
    line.run(
      requester,
      () =>
        new Promise<void>((resolve) => {
          started.push(name);
          finishers.set(name, resolve);
        }),
    );
  const finish = async (name: string) => {
    finishers.get(name)!();
    await sleep(0);
  };
  return { line, started, send, finish };
}

describe("FairLine", () => {
  it("sends one request per user at a time, letting other users' go meanwhile", async () => {
    const { started, send, finish, line } = harness(3);
    const done = [send("a1", { key: "a" }), send("a2", { key: "a" }), send("b1", { key: "b" })];
    await sleep(0);
    assert.deepEqual(started, ["a1", "b1"]); // a slot is free, but a2 waits for a1
    await finish("a1");
    assert.deepEqual(started, ["a1", "b1", "a2"]);
    await finish("a2");
    await finish("b1");
    await Promise.all(done);
    assert.deepEqual(line.stats(), { inFlight: 0, sentInWindow: 3, waiting: 0 });
  });

  it("sends first tries before retries, and users take turns within each", async () => {
    const { started, send, finish } = harness(1);
    const done = [
      send("x", { key: "x" }), // holds the only slot while the rest arrive
      send("a-retry", { key: "a", again: true }),
      send("b1", { key: "b" }),
      send("b2", { key: "b" }),
      send("a1", { key: "a" }),
      send("c1", { key: "c" }),
      send("c-retry", { key: "c", again: true }),
    ];
    await sleep(0);
    for (const name of ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]) await finish(name);
    await Promise.all(done);
    // b's second waits behind a's and c's first; the retries wait behind every first try, a's arrived first.
    assert.deepEqual(started, ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]);
  });

  it("never sends more in a window than its limit, and sends the rest as the window moves", async () => {
    const line = new FairLine(() => ({ maxInFlight: 10, perWindow: 3 }), 150);
    const startedAt: number[] = [];
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 7 }, (_, i) => line.run({ key: `u${i}` }, async () => void startedAt.push(Date.now() - t0))));
    assert.equal(startedAt.length, 7);
    // A start is seen a little after the line sends it, by however late the test gets to run under load.
    const late = 25;
    for (const at of startedAt)
      assert.ok(startedAt.filter((other) => other >= at && other < at + 150 - late).length <= 3, String(startedAt));
    assert.ok(startedAt[6]! >= 300, String(startedAt)); // the third window
  });

  it("frees a request's place when it fails", async () => {
    const line = new FairLine(() => ({ maxInFlight: 1, perWindow: 100 }));
    await assert.rejects(
      line.run({ key: "a" }, async () => Promise.reject(new Error("boom"))),
      /boom/,
    );
    assert.equal(await line.run({ key: "a" }, async () => "next"), "next");
  });
});
