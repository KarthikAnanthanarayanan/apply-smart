import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appliesInABurst, lessonsByUser, type FeedbackRow } from "../userFeedback.js";

const NOW = new Date("2026-12-06T00:00:00Z");
const OLD_ACCOUNT = new Date("2026-11-01T00:00:00Z");
const row = (over: Partial<FeedbackRow>): FeedbackRow => ({
  user_id: "u1",
  job_id: "j1",
  best_pos: 5,
  seen_count: 0,
  outcome: 1,
  updated_at: new Date("2026-12-01T00:00:00Z"),
  account_created: OLD_ACCOUNT,
  ...over,
});

describe("what users did, as lessons", () => {
  // The lessons of job j1 for a user who also has a GOOD and a BAD, so their lessons are kept.
  const others = [row({ job_id: "bad", outcome: 0, seen_count: 2, best_pos: 1 }), row({ job_id: "good", outcome: 1, best_pos: 1 })];
  const lessonsOf = (over: Partial<FeedbackRow>) =>
    lessonsByUser([...others, row(over)], NOW)
      .get("u1")
      ?.filter((lesson) => lesson.jobId === "j1");

  it("makes an apply kept GOOD, weighted by how far down it was found", () => {
    assert.deepEqual(
      lessonsOf({ outcome: 1, best_pos: 1 })?.map((lesson) => [lesson.label, lesson.weight]),
      [["GOOD", 1]],
      "the top counts least",
    );
    assert.equal(lessonsOf({ outcome: 1, best_pos: 3 })?.[0]?.weight, 2);
    assert.equal(lessonsOf({ outcome: 1, best_pos: 50 })?.[0]?.weight, 3, "capped");
    assert.equal(lessonsOf({ outcome: 1, best_pos: null })?.[0]?.weight, 3, "found outside Yours");
  });

  it("makes a job seen twice in the top 20 and never applied to a quarter-weight BAD, and anything less nothing", () => {
    assert.equal(lessonsOf({ outcome: 0, seen_count: 2, best_pos: 20 })?.[0]?.weight, 0.25);
    assert.deepEqual(lessonsOf({ outcome: 0, seen_count: 1, best_pos: 3 }), []);
    assert.deepEqual(lessonsOf({ outcome: 0, seen_count: 5, best_pos: 21 }), []);
    assert.deepEqual(lessonsOf({ outcome: 0, seen_count: 5, best_pos: null }), []);
  });
});

describe("safety guards", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, seconds));

  it("drops applies made in a burst (more than 3 within a minute), keeping spaced-out ones", () => {
    const rows = [0, 10, 20, 30, 300].map((s, i) => row({ job_id: `j${i}`, updated_at: at(s) }));
    assert.deepEqual([...appliesInABurst(rows)].sort(), ["j0", "j1", "j2", "j3"]);
  });

  it("ignores accounts under a day old, and users without both a GOOD and a BAD", () => {
    const rows = [
      row({ user_id: "new", job_id: "a", outcome: 1, account_created: new Date(NOW.getTime() - 3600_000) }),
      row({ user_id: "new", job_id: "b", outcome: 0, seen_count: 2, best_pos: 1, account_created: new Date(NOW.getTime() - 3600_000) }),
      row({ user_id: "onlyGood", job_id: "a", outcome: 1 }),
      row({ user_id: "both", job_id: "a", outcome: 1 }),
      row({ user_id: "both", job_id: "b", outcome: 0, seen_count: 2, best_pos: 1 }),
    ];
    assert.deepEqual([...lessonsByUser(rows, NOW).keys()], ["both"]);
  });
});
