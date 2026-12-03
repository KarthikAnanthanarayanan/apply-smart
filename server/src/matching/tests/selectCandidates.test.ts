import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeSelection, selectCandidates, titleShares, type FoundJob } from "../selectCandidates.js";

// count jobs for one title, named prefix-0.., from similarity `from` down in steps of `step`.
const jobs = (prefix: string, count: number, from: number, step = 0.001): FoundJob[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, similarity: Math.round((from - i * step) * 10_000) / 10_000 }));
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
  it("gives each title an even share of the places when it finds too few at 0.75", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 200, 0.74)],
        ["midwife", jobs("m", 200, 0.74)],
        ["carer", jobs("c", 200, 0.74)],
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

  it("takes every job at 0.75 or more, however many more than its share", () => {
    // 0.95 down to 0.651: 201 at 0.75 or more.
    const selection = selectCandidates(titles([["nurse", jobs("n", 300, 0.95)]]), 150);
    assert.deepEqual(selection.titles, [{ title: "nurse", share: 150, picked: 201, cutoff: 0.75 }]);
    assert.ok(selection.jobs.every((job) => job.similarity >= 0.75));
  });

  it("steps a title's cut-off down by 0.05 until its share is full, taking no more than its share below 0.75", () => {
    // 0.80 down to 0.51: 6 at 0.75 or more, 11 at 0.70, 16 at 0.65, 21 at 0.60.
    const found = jobs("n", 30, 0.8, 0.01);
    assert.deepEqual(selectCandidates(titles([["nurse", found]]), 11).titles[0], { title: "nurse", share: 11, picked: 11, cutoff: 0.7 });
    assert.deepEqual(selectCandidates(titles([["nurse", found]]), 13).titles[0], { title: "nurse", share: 13, picked: 13, cutoff: 0.65 });
  });

  it("has no floor: it steps down until no ungraded jobs are left, taking all of them", () => {
    // 0.80 down to 0.22 in 0.02 steps.
    const found = jobs("n", 30, 0.8, 0.02);
    const selection = selectCandidates(titles([["nurse", found]]), 250);
    assert.deepEqual(selection.titles[0], { title: "nurse", share: 250, picked: 30, cutoff: 0.2 });
    assert.equal(selection.jobs.length, 30);
  });

  it("stops at 0.75 when a title found nothing", () => {
    assert.deepEqual(selectCandidates(titles([["nurse", []]]), 250).titles[0], { title: "nurse", share: 250, picked: 0, cutoff: 0.75 });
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
    );
    assert.deepEqual(selection.jobs, [
      { id: "shared", similarity: 0.93, matched_title: "midwife" },
      { id: "n", similarity: 0.9, matched_title: "nurse" },
    ]);
  });

  it("doesn't top up when titles overlap: the merge can leave fewer than the run's places", () => {
    const same = jobs("j", 200, 0.7, 0.0001);
    const selection = selectCandidates(
      titles([
        ["nurse", same],
        ["midwife", same],
      ]),
      100,
    );
    assert.deepEqual(
      selection.titles.map((t) => t.picked),
      [50, 50],
    );
    assert.equal(selection.jobs.length, 50);
  });

  it("takes nothing with no places or no titles", () => {
    assert.deepEqual(selectCandidates(titles([["nurse", jobs("n", 10, 0.7)]]), 0).jobs, []);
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
  it("logs each title's jobs taken and its final cut-off", () => {
    const selection = selectCandidates(
      titles([
        ["nurse", jobs("n", 21, 0.8, 0.01)],
        ["midwife", jobs("m", 300, 0.95)],
      ]),
      250,
    );
    assert.equal(describeSelection(selection), '"nurse" 21/125 at 0.60, "midwife" 201/125 at 0.75');
    assert.equal(describeSelection(selectCandidates(new Map(), 250)), "no title's jobs loaded");
  });
});
