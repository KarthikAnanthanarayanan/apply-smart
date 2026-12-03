import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeSelection, MATCH_FLOOR, selectCandidates, type FoundJob } from "../selectCandidates.js";

// count jobs for one title, named prefix-0.., from similarity `from` down in steps of `step`.
const jobs = (prefix: string, count: number, from: number, step = 0.001): FoundJob[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, similarity: Math.round((from - i * step) * 10_000) / 10_000 }));
const titles = (entries: [string, FoundJob[]][]) => new Map(entries);

describe("selectCandidates", () => {
  it("splits the run's places evenly across the titles", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 200, 0.95)],
        ["midwife", jobs("m", 200, 0.95)],
        ["carer", jobs("c", 200, 0.95)],
      ]),
      250,
    );
    assert.deepEqual(
      selection.titles.map((t) => [t.title, t.share, t.picked]),
      [
        ["nurse", 84, 84],
        ["midwife", 83, 83],
        ["carer", 83, 83],
      ],
    );
    assert.equal(selection.jobs.length, 250);
  });

  it("keeps a title's cut-off at 0.75 when that fills its share", () => {
    const selection = selectCandidates(titles([["nurse", jobs("n", 300, 0.95)]]), 150);
    assert.deepEqual(selection.titles, [{ title: "nurse", share: 150, picked: 150, cutoff: 0.75 }]);
    assert.ok(selection.jobs.every((job) => job.similarity >= 0.75));
  });

  it("steps a title's cut-off down by 0.05 while it's short, never below the floor", () => {
    // 0.80 down to 0.51: 6 at 0.75 or more, 11 at 0.70, 16 at 0.65, 21 at 0.60.
    const found = jobs("n", 30, 0.8, 0.01);
    assert.deepEqual(selectCandidates(titles([["nurse", found]]), 11, 0).titles[0], { title: "nurse", share: 11, picked: 11, cutoff: 0.7 });
    const short = selectCandidates(titles([["nurse", found]]), 250, 0);
    assert.deepEqual(short.titles[0], { title: "nurse", share: 250, picked: 21, cutoff: 0.6 });
    assert.ok(short.jobs.every((job) => job.similarity >= MATCH_FLOOR));
    assert.equal(short.lowest, 0.6);
  });

  it("keeps a job two titles found once, with its highest similarity and the title that gave it", () => {
    const selection = selectCandidates(
      titles([
        [
          "nurse",
          [
            { id: "shared", similarity: 0.8 },
            { id: "n", similarity: 0.9 },
          ],
        ],
        ["midwife", [{ id: "shared", similarity: 0.93 }]],
      ]),
      250,
      0,
    );
    assert.deepEqual(selection.jobs, [
      { id: "shared", similarity: 0.93, matched_title: "midwife" },
      { id: "n", similarity: 0.9, matched_title: "nurse" },
    ]);
  });

  it("tops up to 100 from any title's next nearest when merging leaves fewer, at or above the floor", () => {
    // Both titles find the same 90 jobs, so each fills its 50-place share but the merge keeps only 50; the next nearest
    // make up the rest to 100, and the one under the floor is never taken.
    const same = jobs("j", 90, 0.95);
    const selection = selectCandidates(
      titles([
        ["nurse", same],
        ["midwife", [...same, { id: "low", similarity: 0.59 }]],
      ]),
      100,
    );
    assert.equal(selection.jobs.length, 90);
    assert.equal(selection.toppedUp, 40);
    assert.ok(!selection.jobs.some((job) => job.id === "low"));

    const wide = selectCandidates(
      titles([
        ["nurse", jobs("a", 50, 0.95)],
        ["midwife", jobs("a", 200, 0.95)],
      ]),
      100,
    );
    assert.equal(wide.jobs.length, 100);
  });

  it("never takes more than the run's places, and nothing with none", () => {
    const many = titles([
      ["nurse", jobs("n", 300, 0.99, 0.0001)],
      ["midwife", jobs("m", 300, 0.99, 0.0001)],
    ]);
    assert.equal(selectCandidates(many, 250).jobs.length, 250);
    assert.equal(selectCandidates(many, 60).jobs.length, 60);
    assert.deepEqual(selectCandidates(many, 0).jobs, []);
    assert.deepEqual(selectCandidates(new Map(), 250).jobs, []);
  });

  it("orders jobs most similar first", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 5, 0.9)],
        ["midwife", jobs("m", 5, 0.95)],
      ]),
      250,
      0,
    );
    const similarities = selection.jobs.map((job) => job.similarity);
    assert.deepEqual(
      similarities,
      [...similarities].sort((a, b) => b - a),
    );
  });
});

describe("describeSelection", () => {
  it("logs each title's jobs and cut-off, the top-ups and the lowest similarity", () => {
    const selection = selectCandidates(titles([["nurse", jobs("n", 21, 0.8, 0.01)]]), 250, 0);
    assert.equal(describeSelection(selection), '"nurse" 21/250 at 0.60; 0 topped up; lowest similarity 0.600');
    assert.equal(describeSelection(selectCandidates(new Map(), 250)), "no embedded titles; 0 topped up; lowest similarity none");
  });
});
