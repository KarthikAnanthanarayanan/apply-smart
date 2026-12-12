import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { FairLine, type Requester } from "../fairLine.js";

// Requests that finish only when the test says so, recording the order they started in.
class Harness {
  readonly started: string[] = [];
  readonly finishers = new Map<string, () => void>();
  readonly line: FairLine;

  constructor(maxInFlight: number) {
    this.line = new FairLine(() => ({ maxInFlight, perWindow: 1_000 }));
  }

  send(name: string, requester: Requester) {
    return this.line.run(
      requester,
      () =>
        new Promise<void>((resolve) => {
          this.started.push(name);
          this.finishers.set(name, resolve);
        }),
    );
  }

  async finish(name: string) {
    this.finishers.get(name)!();
    await sleep(0);
  }
}

describe("FairLine", () => {
  it("sends one request per user at a time, letting other users' go meanwhile", async () => {
    const h = new Harness(3);
    const done = [h.send("a1", { key: "a" }), h.send("a2", { key: "a" }), h.send("b1", { key: "b" })];
    await sleep(0);
    assert.deepEqual(h.started, ["a1", "b1"]); // a slot is free, but a2 waits for a1
    await h.finish("a1");
    assert.deepEqual(h.started, ["a1", "b1", "a2"]);
    await h.finish("a2");
    await h.finish("b1");
    await Promise.all(done);
  });

  it("sends first tries before retries, and users take turns within each", async () => {
    const h = new Harness(1);
    const done = [
      h.send("x", { key: "x" }), // holds the only slot while the rest arrive
      h.send("a-retry", { key: "a", again: true }),
      h.send("b1", { key: "b" }),
      h.send("b2", { key: "b" }),
      h.send("a1", { key: "a" }),
      h.send("c1", { key: "c" }),
      h.send("c-retry", { key: "c", again: true }),
    ];
    await sleep(0);
    for (const name of ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]) await h.finish(name);
    await Promise.all(done);
    // b's second waits behind a's and c's first; the retries wait behind every first try, a's arrived first.
    assert.deepEqual(h.started, ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]);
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
