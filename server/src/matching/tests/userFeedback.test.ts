import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appliesInABurst,
  enoughNewFeedback,
  lessonFromRow,
  lessonsByUser,
  MAX_LESSONS_PER_USER,
  splitOldestAndNewest,
  usableLessons,
  weightByPlace,
  type FeedbackRow,
  type Lesson,
} from "../userFeedback.js";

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
  it("makes an apply kept GOOD, weighted by how far down it was found", () => {
    assert.deepEqual(lessonFromRow(row({ outcome: 1, best_pos: 1 }))?.label, "GOOD");
    assert.equal(weightByPlace(1), 1); // the top counts least
    assert.equal(weightByPlace(3), 2);
    assert.equal(weightByPlace(50), 3); // capped
    assert.equal(weightByPlace(null), 3); // found outside Yours
  });

  it("makes Undo or Move back BAD, weight 1", () => {
    assert.deepEqual(lessonFromRow(row({ outcome: -1 })), {
      userId: "u1",
      jobId: "j1",
      at: new Date("2026-12-01T00:00:00Z"),
      label: "BAD",
      weight: 1,
    });
  });

  it("makes a job seen twice in the top 20 and never applied to a quarter-weight BAD, and anything less nothing", () => {
    assert.equal(lessonFromRow(row({ outcome: 0, seen_count: 2, best_pos: 20 }))?.weight, 0.25);
    assert.equal(lessonFromRow(row({ outcome: 0, seen_count: 1, best_pos: 3 })), null);
    assert.equal(lessonFromRow(row({ outcome: 0, seen_count: 5, best_pos: 21 })), null);
    assert.equal(lessonFromRow(row({ outcome: 0, seen_count: 5, best_pos: null })), null);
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
      row({ user_id: "new", job_id: "b", outcome: -1, account_created: new Date(NOW.getTime() - 3600_000) }),
      row({ user_id: "onlyGood", job_id: "a", outcome: 1 }),
      row({ user_id: "both", job_id: "a", outcome: 1 }),
      row({ user_id: "both", job_id: "b", outcome: -1 }),
    ];
    assert.deepEqual([...lessonsByUser(rows, NOW).keys()], ["both"]);
  });

  it("keeps at most 25 lessons a user, the newest, and only on jobs scoring can use", () => {
    const lessons: Lesson[] = Array.from({ length: 40 }, (_, i) => ({
      userId: "u",
      jobId: `j${i}`,
      label: i % 2 === 0 ? "GOOD" : "BAD",
      weight: 1,
      at: new Date(Date.UTC(2026, 10, 1 + i)),
    }));
    const kept = usableLessons(lessons, (jobId) => jobId !== "j39");
    assert.equal(kept.length, MAX_LESSONS_PER_USER);
    assert.equal(kept[0]!.jobId, "j38");
    assert.deepEqual(
      usableLessons(lessons, (jobId) => jobId === "j0"),
      [],
    ); // no BAD left to compare with
  });
});

describe("enough new feedback", () => {
  const since = new Date("2026-11-01T00:00:00Z");
  const actions = (n: number, users: number) =>
    Array.from({ length: n }, (_, i) => row({ user_id: `u${i % users}`, job_id: `j${i}`, outcome: i % 3 === 0 ? -1 : 1 }));

  it("runs only with 300 applies and take-backs from 50 users since the last retrain", () => {
    assert.equal(enoughNewFeedback(actions(300, 50), since).enough, true);
    assert.equal(enoughNewFeedback(actions(299, 50), since).enough, false);
    assert.equal(enoughNewFeedback(actions(400, 49), since).enough, false);
  });

  it("doesn't count sightings or anything before the last retrain", () => {
    const rows = [...actions(300, 50).map((r) => ({ ...r, updated_at: new Date("2026-10-01T00:00:00Z") })), row({ outcome: 0 })];
    assert.deepEqual(enoughNewFeedback(rows, since), { actions: 0, users: 0, enough: false });
  });
});

describe("splitting by time", () => {
  it("learns from the oldest 80% and checks on the newest 20%", () => {
    const lessons: Lesson[] = Array.from({ length: 10 }, (_, i) => ({
      userId: "u",
      jobId: `j${i}`,
      label: "GOOD",
      weight: 1,
      at: new Date(Date.UTC(2026, 10, 10 - i)),
    }));
    const { learnFrom, checkOn } = splitOldestAndNewest(lessons);
    assert.equal(learnFrom.length, 8);
    assert.deepEqual(
      checkOn.map((l) => l.jobId),
      ["j1", "j0"],
    );
  });
});
