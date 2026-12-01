import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { saveRetryPacing } from "../../shared/retrySave.js";
import { GeminiDailyQuotaError } from "../../ai/llm/client/errors.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import {
  scoreMatches,
  toMatchRows,
  validScores,
  type Candidate,
  scoringDeps,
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
      { job: 3, score: 10, matches: [], checks: ["Needs a forklift licence"] },
    ]);
    assert.deepEqual(scores.map((score) => score.job), [0, 3]);
    assert.equal(dropped, 3);
  });
});

describe("scoreMatches", () => {
  const PROFILE = { wanted_roles: ["Engineer"], city: "Melbourne", state: "Victoria", level: "mid" };
  const RESUME: ResumeProfile = {
    summary: "Builds things",
    city: "Melbourne",
    state: "Victoria",
    level: "mid",
    years_experience: 4,
    suggested_roles: ["Engineer"],
    skills: ["TypeScript"],
    experience: [],
    education: [],
    projects: [],
  };
  const job = (id: string): Candidate => ({
    id,
    title: "Engineer",
    company_name: "Acme",
    city: "Melbourne",
    state: "Victoria",
    remote: false,
    raw_data: {},
    best_rank: 1,
  });

  // Fake database and Gemini calls; requests counts what would have gone to Gemini.
  function fakes(candidates: Candidate[], overrides: Partial<typeof scoringDeps> = {}) {
    const calls = { requests: 0, candidateLoads: 0, saved: [] as object[], titles: [] as string[], limit: 0 };
    const deps: typeof scoringDeps = {
      loadProfile: async () => PROFILE,
      loadLatestResumeProfile: async () => RESUME,
      mapRoles: async (roles) => new Map(roles.map((role) => [role.toLowerCase(), ["standard-id"]])),
      loadMatchCandidates: async (_userId, titles, limit) => {
        calls.candidateLoads++;
        calls.titles = titles;
        calls.limit = limit;
        return candidates.slice(0, limit);
      },
      saveMatches: async (rows) => {
        calls.saved.push(...rows);
        return null;
      },
      loadExistingJobIds: async (ids) => new Set(ids),
      generateStructured: (async () => {
        calls.requests++;
        return candidates.map((_, i) => ({ job: i, score: 50, matches: [], checks: [] }));
      }) as (typeof scoringDeps)["generateStructured"],
      generationPausedUntil: () => null,
      ...overrides,
    };
    return { deps, calls };
  }

  it("sends no Gemini request when match_candidates returns nothing", async () => {
    const { deps, calls } = fakes([]);
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "nothing new", errors: [] });
    assert.equal(calls.requests, 0);
    assert.equal(calls.candidateLoads, 1);
    assert.deepEqual(calls.saved, []);
  });

  it("loads up to 250 candidates at once, for every role, mapped to a standard title or not", async () => {
    const { deps, calls } = fakes([job("a")], {
      loadProfile: async () => ({ ...PROFILE, wanted_roles: ["Engineer", " Graduate Nurse "] }),
      mapRoles: async () => new Map([["engineer", ["standard-id"]]]),
    });
    assert.equal((await scoreMatches("user", deps)).outcome, "scored");
    assert.equal(calls.candidateLoads, 1);
    assert.equal(calls.limit, 250);
    assert.deepEqual(calls.titles, ["engineer", "graduate nurse"]);
  });

  it("still looks for jobs when no role has a standard title", async () => {
    const { deps, calls } = fakes([job("a")], { mapRoles: async () => new Map() });
    assert.equal((await scoreMatches("user", deps)).outcome, "scored");
    assert.deepEqual(calls.titles, ["engineer"]);
    assert.equal(calls.requests, 1);
  });

  // Answers each request for exactly the jobs it was sent, and records which.
  const batchAnswers = (sent: string[][], failFrom = Infinity) =>
    (async (_schema: unknown, _instruction: string, request: string) => {
      if (sent.length >= failFrom) throw new GeminiDailyQuotaError("generation", Date.now() + 60_000);
      const titles = [...request.matchAll(/^Job (\d+): (\S+) at/gm)];
      sent.push(titles.map((m) => m[2]!));
      return titles.map((m) => ({ job: Number(m[1]), score: 50, matches: [], checks: [] }));
    }) as unknown as (typeof scoringDeps)["generateStructured"];
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...job(`j${i}`), title: `t${i}` }));

  it("scores 250 candidates in 4 requests of up to 63, closest first, saving each batch", async () => {
    const sent: string[][] = [];
    const { deps, calls } = fakes(many(260), { generateStructured: batchAnswers(sent) });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
    assert.deepEqual(sent.map((batch) => batch.length), [63, 63, 63, 61]);
    assert.deepEqual(sent[0], Array.from({ length: 63 }, (_, i) => `t${i}`));
    assert.equal(calls.saved.length, 250);
  });

  it("keeps the batches it scored and leaves the rest for the next night when the budget runs out", async () => {
    const sent: string[][] = [];
    const { deps, calls } = fakes(many(120), { generateStructured: batchAnswers(sent, 1) });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "generation used up", errors: [] });
    assert.equal(sent.length, 1);
    assert.deepEqual(
      (calls.saved as { job_id: string }[]).map((row) => row.job_id),
      Array.from({ length: 63 }, (_, i) => `j${i}`),
    );
  });

  it("sends no Gemini request for a user without a confirmed profile", async () => {
    const { deps, calls } = fakes([job("a")], { loadProfile: async () => null });
    assert.equal((await scoreMatches("user", deps)).outcome, "nothing to score");
    assert.equal(calls.requests, 0);
  });

  it("scores new candidates in one request and saves them", async () => {
    const { deps, calls } = fakes([job("a"), job("b")]);
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
    assert.equal(calls.requests, 1);
    assert.equal(calls.saved.length, 2);
  });

  it("stops without an error, leaving the rest for the next run, when the day's quota runs out mid-run", async () => {
    const { deps, calls } = fakes([job("a")], {
      generateStructured: async () => {
        throw new GeminiDailyQuotaError("generation", Date.now() + 60_000);
      },
    });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "generation used up", errors: [] });
    assert.deepEqual(calls.saved, []);
  });

  it("does nothing, not even loading candidates, once generation is used up for the day", async () => {
    const { deps, calls } = fakes([job("a")], { generationPausedUntil: () => Date.now() + 60_000 });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "generation used up", errors: [] });
    assert.equal(calls.candidateLoads, 0);
    assert.equal(calls.requests, 0);
  });

  it("saves the rest of a batch when one of its jobs was deleted while Gemini scored it", async () => {
    let lookups = 0;
    const saved: { job_id: string }[] = [];
    const { deps } = fakes([job("a"), job("gone"), job("b")], {
      saveMatches: async (rows) => {
        if ((rows as { job_id: string }[]).some((row) => row.job_id === "gone"))
          return 'insert or update on table "job_matches" violates foreign key constraint "job_matches_job_id_fkey"';
        saved.push(...(rows as { job_id: string }[]));
        return null;
      },
      loadExistingJobIds: async (ids) => {
        if (++lookups === 1) throw new Error("Could not look up jobs: fetch failed");
        return new Set(ids.filter((id) => id !== "gone"));
      },
    });
    const realWait = saveRetryPacing.wait;
    saveRetryPacing.wait = async () => {};
    try {
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
    } finally {
      saveRetryPacing.wait = realWait;
    }
    assert.deepEqual(saved.map((row) => row.job_id).sort(), ["a", "b"]);
  });

  it("saves scores whose first save failed instead of losing the Gemini request", async () => {
    const realWait = saveRetryPacing.wait;
    saveRetryPacing.wait = async () => {};
    try {
      let attempts = 0;
      const saved: object[] = [];
      const { deps, calls } = fakes([job("a")], {
        saveMatches: async (rows) => {
          if (++attempts === 1) return "connection reset";
          saved.push(...rows);
          return null;
        },
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(calls.requests, 1);
      assert.equal(saved.length, 1);
    } finally {
      saveRetryPacing.wait = realWait;
    }
  });

  describe("notes that break a rule", () => {
    const scored = (matches: string[], checks: string[]) =>
      (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) throw new Error("unexpected rewrite");
        return [{ job: 0, score: 70, matches, checks }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];

    it("sends no rewrite request when every note is fine, and strips labels", async () => {
      const { deps, calls } = fakes([job("a")], {
        generateStructured: scored(["Eligibility: You finish in 2027, inside their intake"], ["They want 3 years of Go, and you have 1 (eligibility)"]),
      });
      assert.equal((await scoreMatches("user", deps)).outcome, "scored");
      const [row] = calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[];
      assert.deepEqual(row!.gemini_reasons, ["You finish in 2027, inside their intake"]);
      assert.deepEqual(row!.gemini_checks, ["They want 3 years of Go, and you have 1"]);
    });

    it("never saves a broken note, and puts its rewrite back in its place in one request", async () => {
      const requests: { instruction: string; request: string }[] = [];
      const generateStructured = (async (_schema: unknown, instruction: string, request: string) => {
        requests.push({ instruction, request });
        if (requests.length === 1)
          return [{ job: 0, score: 70, matches: ["Your React work aligned with their stack", "You built UniEats in Next.js"], checks: ["Check if you have Streamlit experience"] }];
        return [
          { note: 0, text: "UniEats is built in React, the stack they use" },
          { note: 1, text: "Confirm whether you know Streamlit" }, // still breaks a rule, so dropped
        ];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([job("a")], { generateStructured });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(requests.length, 2);
      assert.match(requests[1]!.request, /Note 0 \(match for Engineer at Acme; uses "aligned", a banned word\): Your React work aligned/);
      assert.match(requests[1]!.request, /Note 1 \(check for Engineer at Acme; asks them something/);
      const saved = calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[];
      assert.deepEqual(saved[0]!.gemini_reasons, ["You built UniEats in Next.js"]);
      assert.deepEqual(saved[0]!.gemini_checks, []);
      assert.deepEqual(saved[1]!.gemini_reasons, ["UniEats is built in React, the stack they use", "You built UniEats in Next.js"]);
      assert.deepEqual(saved[1]!.gemini_checks, []);
    });

    it("drops broken notes, keeping the scores, when the rewrite request fails", async () => {
      let n = 0;
      const generateStructured = (async () => {
        if (n++ === 0) return [{ job: 0, score: 70, matches: ["A robust fit"], checks: [] }];
        throw new Error("Gemini timed out");
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([job("a")], { generateStructured });
      const result = await scoreMatches("user", deps);
      assert.equal(result.outcome, "scored");
      assert.match(result.errors[0]!, /rewriting 1 notes: Gemini timed out/);
      assert.equal(calls.saved.length, 1);
      assert.deepEqual((calls.saved[0] as { gemini_reasons: string[] }).gemini_reasons, []);
    });

    it("costs at most five requests for a full run that needs a rewrite", async () => {
      let requests = 0;
      const generateStructured = (async (_schema: unknown, instruction: string, request: string) => {
        requests++;
        if (instruction.startsWith("You fix notes")) return [];
        const count = [...request.matchAll(/^Job (\d+):/gm)].length;
        return Array.from({ length: count }, (_, i) => ({ job: i, score: 50, matches: ["Your skills align with theirs"], checks: [] }));
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps } = fakes(many(300), { generateStructured });
      await scoreMatches("user", deps);
      assert.equal(requests, 5);
    });
  });
});
