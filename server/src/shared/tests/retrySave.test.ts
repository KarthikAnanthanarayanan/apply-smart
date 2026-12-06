import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { retrySave, saveRetryPacing } from "../retrySave.js";

describe("retrySave", () => {
  const realWait = saveRetryPacing.wait;
  let waits: number[];
  beforeEach(() => {
    waits = [];
    saveRetryPacing.wait = async (ms) => waits.push(ms);
  });
  afterEach(() => {
    saveRetryPacing.wait = realWait;
  });

  it("tries a save that threw again after 1s, then 2s, and returns what the next attempt saved", async () => {
    let attempts = 0;
    const saved = await retrySave(async () => {
      if (++attempts < 3) throw new Error("connection reset");
      return true;
    });
    assert.equal(saved, true);
    assert.deepEqual(waits, [1_000, 2_000]);
  });

  it("gives up after 3 attempts with the last error", async () => {
    let attempts = 0;
    await assert.rejects(
      retrySave(async () => {
        throw new Error(`failure ${++attempts}`);
      }),
      /failure 3/,
    );
    assert.equal(attempts, 3);
  });

  it("doesn't retry a save that worked", async () => {
    let attempts = 0;
    await retrySave(async () => {
      attempts++;
      return null;
    });
    assert.equal(attempts, 1);
    assert.deepEqual(waits, []);
  });
});
