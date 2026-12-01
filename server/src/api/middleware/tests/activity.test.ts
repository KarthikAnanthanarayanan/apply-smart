import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityRecorder } from "../activity.js";

const HOUR = 60 * 60_000;

function recorder(touch: (userId: string) => Promise<void> = async () => {}) {
  const touched: string[] = [];
  let time = 0;
  const record = activityRecorder(
    async (userId) => {
      touched.push(userId);
      await touch(userId);
    },
    () => time,
  );
  return { record, touched, advance: (ms: number) => (time += ms) };
}

describe("activityRecorder", () => {
  it("records each user at most once a day", () => {
    const { record, touched, advance } = recorder();
    record("alice");
    record("alice");
    record("bob");
    advance(23 * HOUR);
    record("alice");
    assert.deepEqual(touched, ["alice", "bob"]);
    advance(HOUR);
    record("alice");
    assert.deepEqual(touched, ["alice", "bob", "alice"]);
  });

  it("doesn't hold up the request while it writes", () => {
    const { record, touched } = recorder(() => new Promise(() => {}));
    assert.equal(record("alice"), undefined);
    assert.deepEqual(touched, ["alice"]);
  });

  it("tries again on the next request when the write failed", async () => {
    const { record, touched } = recorder(async () => {
      throw new Error("database down");
    });
    const logged = console.error;
    console.error = () => {};
    try {
      record("alice");
      await new Promise((resolve) => setImmediate(resolve));
      record("alice");
    } finally {
      console.error = logged;
    }
    assert.deepEqual(touched, ["alice", "alice"]);
  });
});
