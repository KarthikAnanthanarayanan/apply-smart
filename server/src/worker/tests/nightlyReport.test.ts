import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NightlyReport } from "../nightlyReport.js";

function report() {
  const counts = new Map<string, number>([["tag-job-titles", 5]]); // from an earlier night
  const lines: string[] = [];
  const nightly = new NightlyReport(
    () => new Map(counts),
    () => 42,
    () => 300,
    (line) => lines.push(line),
  );
  const send = (step: string, n: number) => counts.set(step, (counts.get(step) ?? 0) + n);
  return { nightly, lines, send };
}

describe("NightlyReport", () => {
  it("logs tonight's requests by step and the skipped users once the last scoring job settles", () => {
    const { nightly, lines, send } = report();
    nightly.start();
    send("tag-job-titles", 3);
    nightly.scoringDispatched(3, 7);
    send("score-matches", 1);
    nightly.scoringSettled("scored");
    nightly.scoringSettled("nothing new");
    assert.deepEqual(lines, []);
    send("on demand", 2);
    nightly.scoringSettled("generation used up");
    assert.deepEqual(lines, [
      "Nightly run finished: 6 generation requests (tag-job-titles 3, score-matches 1, on demand 2), " +
        "background budget 42/300 used today. Scoring: 3 users queued, 1 scored, 7 skipped as inactive, " +
        "1 with nothing new, 0 not ready to score, 1 left for the next run, 0 stopped for a profile change, 0 failed",
    ]);
    nightly.scoringSettled("scored"); // a straggler after the log is ignored
    assert.equal(lines.length, 1);
  });

  it("logs straight away when no one was queued", () => {
    const { nightly, lines } = report();
    nightly.start();
    nightly.scoringDispatched(0, 4);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /0 generation requests, .* 0 users queued, 0 scored, 4 skipped as inactive/);
  });

  it("logs when scoring was skipped because generation was already used up", () => {
    const { nightly, lines, send } = report();
    nightly.start();
    send("tag-job-titles", 300);
    nightly.scoringPaused();
    assert.match(lines[0]!, /^Nightly run finished: 300 generation requests \(tag-job-titles 300\)/);
  });

  it("says when it counts from a worker restart instead of the start of the run", () => {
    const { nightly, lines } = report();
    nightly.scoringDispatched(1, 0);
    nightly.scoringSettled("failed");
    assert.match(lines[0]!, /^Nightly run finished: 5 generation requests since the worker restarted \(tag-job-titles 5\)/);
    assert.match(lines[0]!, /1 failed$/);
  });
});
