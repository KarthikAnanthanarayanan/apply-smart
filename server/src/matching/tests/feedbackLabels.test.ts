import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  burstApplies,
  clampToLive,
  enoughData,
  labelOf,
  MAX_LABELS_PER_USER,
  MIN_ACTIONS,
  MIN_USERS,
  passesGate,
  positionWeight,
  splitByTime,
  usableLabels,
  userLabels,
  type FeedbackRow,
} from "../feedbackLabels.js";
import { MODEL } from "../weights.js";

const NOW = new Date("2026-12-20T00:00:00Z");
const OLD_ACCOUNT = new Date("2026-11-01T00:00:00Z");
let n = 0;
const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  user_id: "u1",
  job_id: `job-${++n}`,
  best_pos: 5,
  seen_count: 1,
  outcome: 0,
  updated_at: new Date(Date.UTC(2026, 11, 10, 0, n)), // a minute apart, so no burst unless asked
  account_created: OLD_ACCOUNT,
  ...over,
});

describe("labelOf", () => {
  it("maps applied and kept to GOOD, taken back to BAD, and seen twice near the top to a weak BAD", () => {
    assert.equal(labelOf(row({ outcome: 1 }))?.label, "GOOD");
    assert.deepEqual([labelOf(row({ outcome: -1 }))?.label, labelOf(row({ outcome: -1 }))?.weight], ["BAD", 1]);
    const seen = labelOf(row({ outcome: 0, seen_count: 2, best_pos: 20 }));
    assert.deepEqual([seen?.label, seen?.weight], ["BAD", 0.25]);
  });

  it("ignores a job seen once, seen only further down, or with no place", () => {
    assert.equal(labelOf(row({ outcome: 0, seen_count: 1, best_pos: 1 })), null);
    assert.equal(labelOf(row({ outcome: 0, seen_count: 5, best_pos: 21 })), null);
    assert.equal(labelOf(row({ outcome: 0, seen_count: 5, best_pos: null })), null);
  });
});

describe("positionWeight", () => {
  it("counts an apply further down more, log2(place + 1), at most 3", () => {
    assert.equal(positionWeight(1), 1);
    assert.equal(positionWeight(3), 2);
    assert.ok(Math.abs(positionWeight(5) - Math.log2(6)) < 1e-12);
    assert.equal(positionWeight(7), 3);
    assert.equal(positionWeight(200), 3);
    assert.equal(positionWeight(null), 3); // applied to from outside Yours
    assert.equal(labelOf(row({ outcome: 1, best_pos: 3 }))?.weight, 2);
  });
});

describe("spam guards", () => {
  it("ignores accounts under a day old", () => {
    const young = new Date(NOW.getTime() - 23 * 60 * 60_000);
    const rows = [row({ outcome: 1, account_created: young }), row({ outcome: -1, account_created: young })];
    assert.equal(userLabels(rows, NOW).size, 0);
    const grown = rows.map((r) => ({ ...r, account_created: new Date(NOW.getTime() - 25 * 60 * 60_000) }));
    assert.equal(userLabels(grown, NOW).size, 1);
  });

  it("ignores the applies of a burst, more than 3 within 60 seconds", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, s));
    const burst = [0, 10, 20, 30].map((s) => row({ outcome: 1, updated_at: at(s) }));
    const calm = [row({ outcome: 1, updated_at: at(200) }), row({ outcome: 1, updated_at: at(400) })];
    assert.deepEqual([...burstApplies([...burst, ...calm])].sort(), burst.map((r) => r.job_id).sort());
    assert.equal(burstApplies([0, 30, 59].map((s) => row({ outcome: 1, updated_at: at(s) }))).size, 0); // 3 is fine

    const labels = userLabels([...burst, ...calm, row({ outcome: -1 })], NOW).get("u1")!;
    assert.deepEqual(
      labels.filter((l) => l.label === "GOOD").map((l) => l.jobId),
      calm.map((r) => r.job_id),
    );
  });

  it("keeps at most 25 labels a user, the most recent", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row({ outcome: i % 2 ? 1 : -1 }));
    const kept = usableLabels(userLabels(rows, NOW).get("u1")!, () => true);
    assert.equal(kept.length, MAX_LABELS_PER_USER);
    assert.deepEqual(
      kept.map((l) => l.jobId).sort(),
      rows
        .slice(-MAX_LABELS_PER_USER)
        .map((r) => r.job_id)
        .sort(),
    );
  });
});

describe("usable jobs and pairs", () => {
  it("skips jobs scoring can't use (closed, or capped by a hard requirement), and a user left without a pair", () => {
    const good = row({ outcome: 1 });
    const capped = row({ outcome: -1 });
    const bad = row({ outcome: -1 });
    const labels = userLabels([good, capped, bad], NOW).get("u1")!;
    assert.deepEqual(
      usableLabels(labels, (id) => id !== capped.job_id).map((l) => l.jobId),
      [bad.job_id, good.job_id],
    );
    assert.deepEqual(
      usableLabels(labels, (id) => id !== good.job_id),
      [],
    );
  });

  it("skips users with only applies, or only take-backs", () => {
    const users = userLabels(
      [
        row({ user_id: "applies", outcome: 1 }),
        row({ user_id: "applies", outcome: 1 }),
        row({ user_id: "backs", outcome: -1 }),
        row({ user_id: "both", outcome: 1 }),
        row({ user_id: "both", outcome: 0, seen_count: 3, best_pos: 2 }),
      ],
      NOW,
    );
    assert.deepEqual([...users.keys()], ["both"]);
  });
});

describe("splitByTime", () => {
  it("trains on the oldest 80% and holds out the newest 20%", () => {
    const labels = Array.from({ length: 10 }, (_, i) => labelOf(row({ outcome: i % 2 ? 1 : -1 }))!).reverse();
    const { train, holdout } = splitByTime(labels);
    assert.equal(train.length, 8);
    assert.equal(holdout.length, 2);
    assert.ok(Math.max(...train.map((l) => l.at.getTime())) < Math.min(...holdout.map((l) => l.at.getTime())));
  });
});

describe("enoughData", () => {
  const since = new Date("2026-12-05T00:00:00Z");
  const actions = (count: number, users: number, at = new Date("2026-12-10T00:00:00Z")) =>
    Array.from({ length: count }, (_, i) => row({ user_id: `u${i % users}`, outcome: i % 3 ? 1 : -1, updated_at: at }));

  it(`needs ${MIN_ACTIONS} applies or take-backs from ${MIN_USERS} users since the last retrain`, () => {
    assert.deepEqual(enoughData(actions(MIN_ACTIONS, MIN_USERS), since), { actions: MIN_ACTIONS, users: MIN_USERS, enough: true });
    assert.equal(enoughData(actions(MIN_ACTIONS - 1, MIN_USERS), since).enough, false);
    assert.equal(enoughData(actions(1000, MIN_USERS - 1), since).enough, false);
  });

  it("counts neither sightings nor actions before the last retrain", () => {
    const seen = Array.from({ length: 500 }, (_, i) => row({ user_id: `u${i % 60}`, outcome: 0 }));
    const old = actions(400, 60, new Date("2026-12-01T00:00:00Z"));
    assert.deepEqual(enoughData([...seen, ...old], since), { actions: 0, users: 0, enough: false });
  });
});

describe("clampToLive", () => {
  it("keeps every number within 20% of its live value", () => {
    const live = { intercept: MODEL.intercept, weights: MODEL.weights };
    const wild = {
      intercept: MODEL.intercept * 3,
      weights: Object.fromEntries(Object.entries(MODEL.weights).map(([k, v], i) => [k, i % 2 ? v * 0.1 : v * 1.1])) as typeof MODEL.weights,
    };
    const clamped = clampToLive(wild, live);
    assert.ok(Math.abs(clamped.intercept - live.intercept * 1.2) < 1e-9 || Math.abs(clamped.intercept - live.intercept * 0.8) < 1e-9);
    for (const [feature, value] of Object.entries(clamped.weights)) {
      const was = live.weights[feature as keyof typeof live.weights];
      assert.ok(Math.abs(value - was) <= Math.abs(was) * 0.2 + 1e-12, feature);
    }
    assert.equal(clamped.weights.roleMatch, MODEL.weights.roleMatch * 1.1); // within reach: unchanged
  });
});

describe("passesGate", () => {
  it("keeps the live model unless the new one is no worse on both holdouts", () => {
    assert.equal(
      passesGate([
        { name: "feedback", next: 0.2, live: 0.21 },
        { name: "test", next: 0.17, live: 0.17 },
      ]).pass,
      true,
    );
    const worse = passesGate([
      { name: "feedback", next: 0.15, live: 0.21 },
      { name: "test", next: 0.18, live: 0.17 },
    ]);
    assert.equal(worse.pass, false);
    assert.match(worse.reasons[0]!, /test: loss 0.1800 is above the live model's 0.1700/);
    assert.equal(passesGate([{ name: "feedback", next: NaN, live: 0.2 }]).pass, false);
  });
});
