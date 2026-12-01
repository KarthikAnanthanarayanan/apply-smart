import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickActiveUsers } from "../activeUsers.js";

const DAY = 24 * 60 * 60_000;
const now = Date.parse("2026-12-01T00:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("pickActiveUsers", () => {
  it("keeps users active within the window and counts the rest", () => {
    const users = [
      { id: "today", last_active_at: ago(0) },
      { id: "edge", last_active_at: ago(14 * DAY) },
      { id: "lapsed", last_active_at: ago(14 * DAY + 1) },
      { id: "never", last_active_at: null },
    ];
    assert.deepEqual(pickActiveUsers(users, 14, now), { active: ["today", "edge"], inactive: 2 });
  });

  it("follows the window it's given", () => {
    const users = [{ id: "a", last_active_at: ago(3 * DAY) }];
    assert.deepEqual(pickActiveUsers(users, 2, now), { active: [], inactive: 1 });
    assert.deepEqual(pickActiveUsers(users, 3, now), { active: ["a"], inactive: 0 });
  });
});
