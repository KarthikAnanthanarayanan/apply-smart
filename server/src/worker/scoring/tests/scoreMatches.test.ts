import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mergeCandidates,
  selectCandidates,
  toMatchRows,
  validScores,
  type Candidate,
} from "../scoreMatches.js";

const AT = "2026-11-30T00:00:00.000Z";

describe("toMatchRows", () => {
  it("maps each job number to its job in the batch", () => {
    const rows = toMatchRows(
      "user",
      [{ id: "a" }, { id: "b" }],
      [
        { job: 1, score: 80, matches: [" TypeScript "], checks: [] },
        { job: 0, score: 20, matches: [], checks: ["Needs 10 years", ""] },
      ],
      AT,
    );
    assert.deepEqual(rows, [
      { user_id: "user", job_id: "b", match_score: 80, gemini_reasons: ["TypeScript"], gemini_checks: [], scored_at: AT },
      { user_id: "user", job_id: "a", match_score: 20, gemini_reasons: [], gemini_checks: ["Needs 10 years"], scored_at: AT },
    ]);
  });

  it("drops job numbers outside the batch and repeats", () => {
    const rows = toMatchRows(
      "user",
      [{ id: "a" }],
      [
        { job: 0, score: 70, matches: [], checks: [] },
        { job: 0, score: 10, matches: [], checks: [] },
        { job: 5, score: 90, matches: [], checks: [] },
      ],
      AT,
    );
    assert.deepEqual(rows.map((row) => [row.job_id, row.match_score]), [["a", 70]]);
  });
});

describe("validScores", () => {
  it("keeps valid items and drops only the invalid ones", () => {
    const { scores, dropped } = validScores([
      { job: 0, score: 75, matches: ["Node.js"], checks: [] },
      { job: 1, score: 101, matches: [], checks: [] },
      { job: 2, score: 50, matches: ["a", "b", "c", "d"], checks: [] },
      "not an object",
      { job: 3, score: 10, matches: [], checks: ["Needs a clearance"] },
    ]);
    assert.deepEqual(scores.map((score) => score.job), [0, 3]);
    assert.equal(dropped, 3);
  });
});

// Unscored jobs available at each rank, served like match_candidates: rank <= maxRank, closest first, capped at limit.
function fakeCandidates(jobsPerRank: Record<number, number>) {
  const pool: Candidate[] = Object.entries(jobsPerRank).flatMap(([rank, count]) =>
    Array.from({ length: count }, (_, i) => ({
      id: `r${rank}-${i}`,
      title: "Software Engineer",
      company_name: "Acme",
      city: null,
      state: "New South Wales",
      remote: false,
      raw_data: {},
      best_rank: Number(rank),
      similarity: null,
    })),
  );
  const ranksAsked: number[] = [];
  const fetch = async (maxRank: number, limit: number) => {
    ranksAsked.push(maxRank);
    return pool
      .filter((job) => job.best_rank! <= maxRank)
      .sort((a, b) => a.best_rank! - b.best_rank!)
      .slice(0, limit);
  };
  return { fetch, ranksAsked };
}

describe("selectCandidates", () => {
  it("never widens when rank 1 has enough jobs", async () => {
    const { fetch, ranksAsked } = fakeCandidates({ 1: 80, 2: 30 });
    const { jobs, maxRank } = await selectCandidates(fetch, 50);
    assert.deepEqual(ranksAsked, [1]);
    assert.equal(maxRank, 1);
    assert.equal(jobs.length, 50);
    assert.ok(jobs.every((job) => job.best_rank === 1));
  });

  it("widens one rank at a time and stops once the limit is reached", async () => {
    const { fetch, ranksAsked } = fakeCandidates({ 1: 10, 2: 15, 3: 40, 4: 40 });
    const { jobs, maxRank } = await selectCandidates(fetch, 50);
    assert.deepEqual(ranksAsked, [1, 2, 3]);
    assert.equal(maxRank, 3);
    assert.equal(jobs.length, 50);
    // Every closer job is kept: widening only fills the rest.
    assert.equal(jobs.filter((job) => job.best_rank! <= 2).length, 25);
  });

  it("stops at rank 5 with what there is", async () => {
    const { fetch, ranksAsked } = fakeCandidates({ 1: 3, 5: 4, 6: 100 });
    const { jobs, maxRank } = await selectCandidates(fetch, 50);
    assert.deepEqual(ranksAsked, [1, 2, 3, 4, 5]);
    assert.equal(maxRank, 5);
    assert.equal(jobs.length, 7);
  });
});

function candidate(id: string, overrides: Partial<Candidate>): Candidate {
  return {
    id,
    title: "Software Engineer",
    company_name: "Acme",
    city: null,
    state: "New South Wales",
    remote: false,
    raw_data: {},
    best_rank: null,
    similarity: null,
    ...overrides,
  };
}

describe("mergeCandidates", () => {
  const NSW = "New South Wales";

  it("lists a job found both ways once, keeping its rank and similarity", () => {
    const jobs = mergeCandidates(
      [candidate("a", { best_rank: 1 }), candidate("b", { best_rank: 2 })],
      [candidate("b", { similarity: 0.9 }), candidate("c", { similarity: 0.9 })],
      NSW,
    );
    assert.deepEqual(jobs.map((job) => job.id), ["a", "b", "c"]);
    assert.equal(jobs[1]!.best_rank, 2);
    assert.equal(jobs[1]!.similarity, 0.9);
  });

  it("puts title and close similarity matches first, then the user's state, remote, elsewhere", () => {
    const jobs = mergeCandidates(
      [
        candidate("title-remote", { best_rank: 1, state: null, remote: true }),
        candidate("title-nsw-rank2", { best_rank: 2 }),
        candidate("title-nsw-rank1", { best_rank: 1 }),
      ],
      [
        candidate("far-nsw", { similarity: 0.4 }),
        candidate("close-vic", { similarity: 0.95, state: "Victoria" }),
        candidate("close-nsw", { similarity: 0.8 }),
        candidate("far-remote", { similarity: 0.5, state: null, remote: true }),
        candidate("far-vic", { similarity: 0.6, state: "Victoria" }),
      ],
      NSW,
    );
    assert.deepEqual(jobs.map((job) => job.id), [
      "title-nsw-rank1",
      "title-nsw-rank2",
      "close-nsw",
      "title-remote",
      "close-vic",
      "far-nsw",
      "far-remote",
      "far-vic",
    ]);
  });

  it("cuts the shortlist at the limit", () => {
    const vector = Array.from({ length: 10 }, (_, i) => candidate(`v${i}`, { similarity: 0.9 - i / 100 }));
    const jobs = mergeCandidates([candidate("t", { best_rank: 1 })], vector, NSW, 4);
    assert.deepEqual(jobs.map((job) => job.id), ["t", "v0", "v1", "v2"]);
  });

  it("doesn't change the jobs passed in", () => {
    const titleJob = candidate("a", { best_rank: 1 });
    mergeCandidates([titleJob], [candidate("a", { similarity: 0.9 })], NSW);
    assert.equal(titleJob.similarity, null);
  });
});

