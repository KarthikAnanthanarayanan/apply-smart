import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasRoom, usableLimit } from "../pacing.js";

describe("per-minute pacing", () => {
  it("keeps a share of each limit for requests a user is waiting on", () => {
    assert.equal(usableLimit(15, true), 15);
    assert.equal(usableLimit(15, false), 12);
    assert.equal(usableLimit(100, false), 80);
    assert.equal(usableLimit(1, false), 1);
  });

  it("counts only the last minute, and always lets a request into an empty window", () => {
    const now = 1_000_000;
    const window = [
      { at: now - 61_000, count: 50 },
      { at: now - 30_000, count: 10 },
    ];
    assert.equal(hasRoom(window, now, 2, 12), true);
    assert.equal(hasRoom(window, now, 3, 12), false);
    assert.equal(hasRoom([], now, 100, 80), true);
  });
});
