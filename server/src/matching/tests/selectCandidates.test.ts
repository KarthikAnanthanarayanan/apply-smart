import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeSelection, selectCandidates, titleShares, type FoundJob } from "../selectCandidates.js";

// count jobs for one title, named prefix-0.., from similarity `from` down in steps of `step`.
const jobs = (prefix: string, count: number, from: number, step = 0.001, graded = false): FoundJob[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, similarity: Math.round((from - i * step) * 10_000) / 10_000, graded }));
const titles = (entries: [string, FoundJob[]][]) => new Map(entries);

describe("titleShares", () => {
  it("splits the places evenly, the first titles taking the remainder", () => {
    assert.deepEqual(
      [...titleShares(["a", "b", "c"], 250)],
      [
        ["a", 84],
        ["b", 83],
        ["c", 83],
      ],
    );
    assert.deepEqual([...titleShares(["a"], 0)], [["a", 0]]);
    assert.deepEqual([...titleShares([], 250)], []);
  });
});

describe("selectCandidates", () => {
  it("gives each title its share of the places when it finds few at 0.75", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 300, 0.74)],
        ["midwife", jobs("m", 300, 0.74)],
        ["carer", jobs("c", 300, 0.74)],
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

  it("takes every job at 0.75 or more, however many more than its share, with no most", () => {
    // 0.95 down to 0.651: 201 at 0.75 or more.
    const selection = selectCandidates(titles([["nurse", jobs("n", 300, 0.95)]]), 150);
    assert.deepEqual(selection.titles, [{ title: "nurse", share: 150, picked: 201 }]);
    assert.ok(selection.jobs.every((job) => job.similarity >= 0.75));
  });

  it("tops up in turn when titles found the same jobs, until the shortlist holds the places", () => {
    const same = jobs("j", 200, 0.7, 0.0001);
    const selection = selectCandidates(
      titles([
        ["nurse", same],
        ["midwife", same],
      ]),
      100,
    );
    assert.equal(selection.jobs.length, 100);
    assert.deepEqual(
      selection.jobs.map((job) => job.id),
      same.slice(0, 100).map((job) => job.id),
    );
  });

  it("tops up from whichever title has jobs left", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 3, 0.7)],
        ["midwife", jobs("m", 300, 0.7)],
      ]),
      10,
    );
    assert.equal(selection.jobs.length, 10);
    assert.equal(selection.jobs.filter((job) => job.matched_title === "midwife").length, 7);
  });

  it("counts jobs already graded, so a run's shortlist stays the same", () => {
    const graded = jobs("g", 5, 0.9, 0.01, true);
    const selection = selectCandidates(titles([["nurse", [...graded, ...jobs("n", 10, 0.7)]]]), 8);
    assert.equal(selection.jobs.length, 8);
    assert.equal(selection.jobs.filter((job) => job.graded).length, 5);
  });

  it("takes every job there is when there are fewer than the places", () => {
    const selection = selectCandidates(titles([["nurse", jobs("n", 30, 0.8, 0.02)]]), 250);
    assert.equal(selection.jobs.length, 30);
  });

  it("keeps a job two titles found once, with its highest similarity and the title that gave it", () => {
    const selection = selectCandidates(
      titles([
        [
          "nurse",
          [
            { id: "shared", similarity: 0.8, graded: false },
            { id: "n", similarity: 0.9, graded: false },
          ],
        ],
        ["midwife", [{ id: "shared", similarity: 0.93, graded: false }]],
      ]),
      250,
    );
    assert.deepEqual(selection.jobs, [
      { id: "shared", similarity: 0.93, graded: false, matched_title: "midwife" },
      { id: "n", similarity: 0.9, graded: false, matched_title: "nurse" },
    ]);
  });

  it("takes only jobs at 0.75 or more with no places, and nothing with no titles", () => {
    assert.deepEqual(selectCandidates(titles([["nurse", jobs("n", 10, 0.7)]]), 0).jobs, []);
    assert.equal(selectCandidates(titles([["nurse", jobs("n", 10, 0.8, 0.01)]]), 0).jobs.length, 6);
    assert.deepEqual(selectCandidates(new Map(), 250).jobs, []);
  });

  it("orders jobs most similar first", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 5, 0.9)],
        ["midwife", jobs("m", 5, 0.95)],
      ]),
      250,
    );
    const similarities = selection.jobs.map((job) => job.similarity);
    assert.deepEqual(
      similarities,
      [...similarities].sort((a, b) => b - a),
    );
  });
});

describe("describeSelection", () => {
  it("logs how far down its jobs each title went, of its share", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 21, 0.8, 0.01)],
        ["midwife", jobs("m", 300, 0.95)],
      ]),
      250,
    );
    assert.equal(describeSelection(selection), '"nurse" 21 (share 125), "midwife" 229 (share 125)');
    assert.equal(describeSelection(selectCandidates(new Map(), 250)), "no title's jobs loaded");
  });
});
