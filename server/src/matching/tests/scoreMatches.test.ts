import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { saveRetryPacing } from "../../shared/retrySave.js";
import { GeminiDailyQuotaError } from "../../ai/llm/client/errors.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import {
  requirementsMet,
  scoreMatches,
  tieBroken,
  toMatchRows,
  validScores,
  type Candidate,
  scoringDeps,
  candidateDetails,
} from "../scoreMatches.js";
import type { ScoredMatch } from "../../../../database/queries/matches.js";

const AT = "2026-11-30T00:00:00.000Z";
const MATCH = "UniEats is built in Next.js, the stack their web team uses";
const CHECK = "They want 3 years of Go, and your resume shows none";
// Notes as Gemini labels them: matches that meet no stated requirement, and checks their resume doesn't show.
const M = (...notes: string[]) => notes.map((note) => ({ note, meets_requirement: false }));
const C = (...notes: string[]) => notes.map((note) => ({ note, resume_shows: "no" as const }));

describe("toMatchRows", () => {
  it("maps each job number to its job in the batch", () => {
    const rows = toMatchRows(
      "user",
      [{ id: "a", matched_title: "engineer" }, { id: "b" }],
      [
        { job: 1, score: 80, matches: M(" TypeScript "), checks: C() },
        { job: 0, score: 20, matches: M(), checks: C("Needs 10 years", "") },
      ],
      AT,
    );
    assert.deepEqual(rows, [
      {
        user_id: "user",
        job_id: "b",
        match_score: 80,
        gemini_reasons: ["TypeScript"],
        gemini_checks: [],
        scored_at: AT,
        profile_hash: null,
        matched_title: null,
      },
      {
        user_id: "user",
        job_id: "a",
        match_score: 20,
        gemini_reasons: [],
        gemini_checks: ["Needs 10 years"],
        scored_at: AT,
        profile_hash: null,
        matched_title: "engineer",
      },
    ]);
  });

  it("drops job numbers outside the batch and repeats", () => {
    const rows = toMatchRows(
      "user",
      [{ id: "a" }],
      [
        { job: 0, score: 70, matches: M(), checks: C() },
        { job: 0, score: 10, matches: M(), checks: C() },
        { job: 5, score: 90, matches: M(), checks: C() },
      ],
      AT,
    );
    assert.deepEqual(
      rows.map((row) => [row.job_id, row.match_score]),
      [["a", 70]],
    );
  });
});

describe("toMatchRows: missing required experience", () => {
  it("caps a score at 70 when a check names experience the job requires and they don't have", () => {
    const rows = toMatchRows(
      "user",
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        {
          job: 0,
          score: 82,
          matches: M(MATCH),
          checks: C("They require 3 years of post-trade maintenance experience, and your resume shows commercial work"),
        },
        { job: 1, score: 82, matches: M(MATCH), checks: C("They prefer 3 years of Go, and your resume shows none") },
        {
          job: 2,
          score: 82,
          matches: M(MATCH),
          checks: [{ note: "They require 5 years in maintenance, and your resume shows 8 years of it", resume_shows: "yes" as const }],
        },
      ],
      AT,
    );
    assert.deepEqual(
      rows.map((row) => [row.job_id, row.match_score]),
      [
        ["a", 70],
        ["b", 82],
        ["c", 83],
      ],
    );
  });
});

describe("tieBroken", () => {
  it("adds a point per stated requirement met, up to 4", () => {
    assert.equal(tieBroken(73, 0), 73);
    assert.equal(tieBroken(73, 2), 75);
    assert.equal(tieBroken(73, 9), 77);
    assert.equal(tieBroken(85, 4), 89);
  });

  it("never crosses the top of a band", () => {
    assert.equal(tieBroken(82, 3), 84);
    assert.equal(tieBroken(65, 4), 69);
    assert.equal(tieBroken(45, 9), 49);
    assert.equal(tieBroken(20, 4), 24);
    assert.equal(tieBroken(98, 4), 100);
  });

  it("never lifts a score past a cap: 30 for far too senior, 50 for too junior, 70 for a missing requirement", () => {
    assert.equal(tieBroken(70, 4), 70);
    assert.equal(tieBroken(68, 4), 69);
    assert.equal(tieBroken(50, 3), 50);
    assert.equal(tieBroken(27, 4), 30);
    assert.equal(tieBroken(30, 4), 30);
  });
});

describe("requirementsMet", () => {
  it("counts matches that meet a stated requirement and checks about one they meet", () => {
    assert.equal(
      requirementsMet({
        matches: [
          { note: "a", meets_requirement: true },
          { note: "b", meets_requirement: false },
          { note: "c", meets_requirement: true },
        ],
        checks: [
          { note: "d", resume_shows: "yes" },
          { note: "e", resume_shows: "partly" },
          { note: "f", resume_shows: "no" },
        ],
      }),
      3,
    );
  });
});

describe("validScores", () => {
  it("keeps valid items and drops only the invalid ones", () => {
    const { scores, dropped } = validScores([
      { job: 0, score: 75, matches: M("Node.js"), checks: C("Wants Go") },
      { job: 1, score: 101, matches: M("a"), checks: C("b") },
      { job: 2, score: 50, matches: M("a", "b", "c", "d"), checks: C("e") },
      "not an object",
      { job: 3, score: 10, matches: M("Your forklift work"), checks: C("Needs a forklift licence") },
      { job: 4, score: 60, matches: M("Node.js"), checks: C() },
      { job: 5, score: 60, matches: M(" "), checks: C("Wants Go") },
    ]);
    assert.deepEqual(
      scores.map((score) => score.job),
      [0, 3],
    );
    assert.equal(dropped, 5);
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
    education: ["Bachelor of Computer Science, UNSW (2027)"],
    projects: [{ name: "UniEats", description: "Meal deal finder", tools: ["Next.js", "React"] }],
  };
  const job = (id: string): Candidate => ({
    id,
    title: "Engineer",
    company_name: "Acme",
    city: "Melbourne",
    state: "Victoria",
    remote: false,
    raw_data: {},
    similarity: 0.9,
    scoring_key: `key-${id}`,
  });

  // Fake database and Gemini calls; requests counts what would have gone to Gemini.
  function fakes(candidates: Candidate[], overrides: Partial<typeof scoringDeps> = {}) {
    const calls = {
      requests: 0,
      candidateLoads: 0,
      saved: [] as object[],
      titles: [] as string[],
      limits: [] as number[],
      embedded: [] as string[][],
    };
    const deps: typeof scoringDeps = {
      loadProfile: async () => PROFILE,
      loadLatestResumeProfile: async () => RESUME,
      embedTitles: async (titles) => {
        calls.embedded.push(titles);
        return { embedded: 0, errors: [], quotaReached: false };
      },
      loadTitleCandidates: async (_userId, title, cutoff, least) => {
        calls.candidateLoads++;
        calls.titles.push(title);
        calls.limits.push(least);
        return candidates.filter((job, i) => i < least || (job.similarity ?? 0.9) >= cutoff);
      },
      saveMatches: async (rows) => {
        calls.saved.push(...rows);
        return null;
      },
      loadExistingJobIds: async (ids) => new Set(ids),
      loadScoredMatches: async () => [],
      loadStaleMatches: async () => [],
      claimRescoreRun: async () => true,
      recordScoringOutcome: async () => {},
      generateStructured: (async () => {
        calls.requests++;
        return candidates.map((_, i) => ({ job: i, score: 50, matches: M(MATCH), checks: C(CHECK) }));
      }) as (typeof scoringDeps)["generateStructured"],
      generationPausedUntil: () => null,
      ...overrides,
    };
    return { deps, calls };
  }

  it("sends no Gemini request when no title finds a job", async () => {
    const { deps, calls } = fakes([]);
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "nothing new", errors: [] });
    assert.equal(calls.requests, 0);
    assert.equal(calls.candidateLoads, 1);
    assert.deepEqual(calls.saved, []);
  });

  it("embeds any title not embedded yet, then loads each normalised title's nearest jobs, up to its share of the run's places", async () => {
    const { deps, calls } = fakes([job("a")], {
      loadProfile: async () => ({ ...PROFILE, wanted_roles: ["Engineer", " Graduate  Nurse ", "engineer"] }),
    });
    assert.equal((await scoreMatches("user", deps)).outcome, "scored");
    assert.deepEqual(calls.embedded, [["engineer", "graduate nurse"]]);
    assert.deepEqual(calls.titles, ["engineer", "graduate nurse"]);
    assert.deepEqual(calls.limits, [125, 125]);
  });

  it("stores the title that found each job, and gives Gemini that title as the role they want", async () => {
    const requests: string[] = [];
    const { deps, calls } = fakes([], {
      loadProfile: async () => ({ ...PROFILE, wanted_roles: ["Engineer", "Nurse"] }),
      loadTitleCandidates: async (_userId, title) =>
        title === "engineer"
          ? [
              { ...job("e"), similarity: 0.9 },
              { ...job("both"), similarity: 0.8 },
            ]
          : [{ ...job("both"), similarity: 0.95 }],
      generateStructured: (async (_schema: unknown, _instruction: string, request: string) => {
        requests.push(request);
        return [0, 1].map((i) => ({ job: i, score: 50, matches: M(MATCH), checks: C(CHECK) }));
      }) as unknown as (typeof scoringDeps)["generateStructured"],
    });
    assert.equal((await scoreMatches("user", deps)).outcome, "scored");
    const titles = new Map((calls.saved as { job_id: string; matched_title: string }[]).map((row) => [row.job_id, row.matched_title]));
    assert.deepEqual(Object.fromEntries(titles), { both: "nurse", e: "engineer" });
    assert.match(requests[0]!, /Job 0: Engineer at Acme\nThey want: nurse\n/);
    assert.match(requests[0]!, /Job 1: Engineer at Acme\nThey want: engineer\n/);
  });

  it("scores the titles it can when one title's jobs fail to load", async () => {
    const { deps, calls } = fakes([job("n")], {
      loadProfile: async () => ({ ...PROFILE, wanted_roles: ["Engineer", "Nurse"] }),
      loadTitleCandidates: async (_userId, title) => {
        if (title === "engineer") throw new Error("Could not load title candidates: timeout");
        return [job("n")];
      },
    });
    const result = await scoreMatches("user", deps);
    assert.equal(result.outcome, "scored");
    assert.match(result.errors.join(), /"engineer" failed/);
    assert.equal(calls.saved.length, 1);
  });

  // Answers each request for exactly the jobs it was sent, and records which.
  const batchAnswers = (sent: string[][], failFrom = Infinity) =>
    (async (_schema: unknown, _instruction: string, request: string) => {
      if (sent.length >= failFrom) throw new GeminiDailyQuotaError("generation", Date.now() + 60_000);
      const titles = [...request.matchAll(/^Job (\d+): (\S+) at/gm)];
      sent.push(titles.map((m) => m[2]!));
      return titles.map((m) => ({ job: Number(m[1]), score: 50, matches: M(MATCH), checks: C(CHECK) }));
    }) as unknown as (typeof scoringDeps)["generateStructured"];
  // Nearest first: j0 is the most similar.
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...job(`j${i}`),
      title: `t${i}`,
      similarity: 0.99 - i / 10_000,
      scoring_key: `key-${String(i).padStart(4, "0")}`,
    }));

  it("scores every candidate the titles find, in requests of 50, in scoring key order, saving each batch", async () => {
    const sent: string[][] = [];
    const { deps, calls } = fakes(many(260), { generateStructured: batchAnswers(sent) });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
    assert.deepEqual(
      sent.map((batch) => batch.length),
      [50, 50, 50, 50, 50, 10],
    );
    assert.deepEqual(
      sent[0],
      Array.from({ length: 50 }, (_, i) => `t${i}`),
    );
    assert.equal(calls.saved.length, 260);
  });

  it("sends at most the concurrency's batches at once, saving each as it's answered", async () => {
    let inFlight = 0;
    let most = 0;
    const saves: number[] = [];
    const answer = batchAnswers([]);
    const { deps } = fakes(many(260), {
      generateStructured: (async (...args: Parameters<typeof answer>) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return answer(...args);
      }) as typeof answer,
      saveMatches: async (rows) => {
        saves.push(rows.length);
        return null;
      },
    });
    assert.deepEqual(await scoreMatches("user", deps, { concurrency: 2 }), { outcome: "scored", errors: [] });
    assert.equal(most, 2);
    assert.deepEqual(
      saves.sort((a, b) => b - a),
      [50, 50, 50, 50, 50, 10],
    );
  });

  it("keeps the batches it scored and leaves the rest for the next night when the budget runs out", async () => {
    const sent: string[][] = [];
    const { deps, calls } = fakes(many(120), { generateStructured: batchAnswers(sent, 1) });
    assert.deepEqual(await scoreMatches("user", deps), { outcome: "generation used up", errors: [] });
    assert.equal(sent.length, 1);
    assert.deepEqual(
      (calls.saved as { job_id: string }[]).map((row) => row.job_id),
      Array.from({ length: 50 }, (_, i) => `j${i}`),
    );
  });

  describe("scoring keys", () => {
    // Postings of one ad in several places: the same scoring key.
    const copies = (key: string, ids: string[]) => ids.map((id) => ({ ...job(id), title: key, scoring_key: key }));

    it("scores postings that share a scoring key once, and saves the score for every one of them", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([...copies("nurse", ["n3", "n1", "n2"]), ...copies("carer", ["c1"])], {
        generateStructured: batchAnswers(sent),
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.deepEqual(sent, [["carer", "nurse"]]);
      assert.deepEqual((calls.saved as { job_id: string }[]).map((row) => row.job_id).sort(), ["c1", "n1", "n2", "n3"]);
    });

    it("grades every job the titles find, sending a scoring key's postings to Gemini once", async () => {
      const sent: string[][] = [];
      const shared = copies("key-0000", ["a", "b", "c", "d", "e"]).map((posting) => ({ ...posting, similarity: 0.999 }));
      const { deps, calls } = fakes([...shared, ...many(300).slice(1)], { generateStructured: batchAnswers(sent) });
      await scoreMatches("user", deps);
      assert.equal(calls.saved.length, 304);
      assert.equal(sent.flat().length, 300);
    });

    // One nurse ad posted in two cities, and another ad, with scoring keys worked out from them.
    const AD = "Care for patients on our surgical ward. AHPRA registration required.";
    const posted = (id: string, city: string, state: string, description = AD): Candidate => {
      const { scoring_key: _, ...rest } = job(id);
      return { ...rest, title: "Nurse", company_name: "Health Co", city, state, raw_data: { description } };
    };

    it("sends identical ads posted in several places in one Gemini call, saving its answer for every posting", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([posted("p1", "Ballarat", "Victoria"), posted("p2", "Cairns", "Queensland")], {
        generateStructured: batchAnswers(sent),
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(sent.flat().length, 1);
      const rows = calls.saved as { job_id: string; match_score: number; gemini_reasons: string[] }[];
      assert.deepEqual(rows.map((row) => row.job_id).sort(), ["p1", "p2"]);
      assert.deepEqual(rows[0]!.gemini_reasons, rows[1]!.gemini_reasons);
      assert.equal(rows[0]!.match_score, rows[1]!.match_score);
    });

    const scoredMatch = (id: string, city: string, state: string, score: number, scoredAt: string): ScoredMatch => ({
      job_id: id,
      match_score: score,
      gemini_reasons: [`Copied match ${score}`],
      gemini_checks: [`Copied check ${score}`],
      profile_hash: null,
      scored_at: scoredAt,
      title: "Nurse",
      company_name: "Health Co",
      city,
      state,
      raw_data: { description: AD },
    });

    it("copies the score and notes of the user's match with the same scoring key instead of asking Gemini", async () => {
      const sent: string[][] = [];
      const companies: string[][] = [];
      const { deps, calls } = fakes(
        [posted("new", "Mildura", "Victoria"), posted("other", "Mildura", "Victoria", "Run our ICU night shift.")],
        {
          generateStructured: batchAnswers(sent),
          loadScoredMatches: async (_user, names) => {
            companies.push(names);
            return [
              scoredMatch("old", "Ballarat", "Victoria", 61, "2026-11-01T00:00:00Z"),
              scoredMatch("older", "Cairns", "Queensland", 55, "2026-10-01T00:00:00Z"),
            ];
          },
        },
      );
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.deepEqual(companies, [["Health Co", "Health Co"]]);
      assert.equal(sent.flat().length, 1, "only the other ad goes to Gemini");
      const copied = (calls.saved as { job_id: string; match_score: number; gemini_reasons: string[]; gemini_checks: string[] }[]).find(
        (row) => row.job_id === "new",
      );
      assert.deepEqual(
        { score: copied?.match_score, reasons: copied?.gemini_reasons, checks: copied?.gemini_checks },
        { score: 61, reasons: ["Copied match 61"], checks: ["Copied check 61"] },
      );
    });

    it("sends no Gemini request when every scoring key is copied", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([posted("new", "Mildura", "Victoria")], {
        generateStructured: batchAnswers(sent),
        loadScoredMatches: async () => [scoredMatch("old", "Ballarat", "Victoria", 61, "2026-11-01T00:00:00Z")],
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(sent.length, 0);
      assert.equal(calls.saved.length, 1);
    });

    it("scores with Gemini when loading the user's matches fails", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([posted("new", "Mildura", "Victoria")], {
        generateStructured: batchAnswers(sent),
        loadScoredMatches: async () => {
          throw new Error("timeout");
        },
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: ["loading scored matches failed: timeout"] });
      assert.equal(sent.length, 1);
      assert.equal(calls.saved.length, 1);
    });

    it("sends the same batches whatever order the candidates come in", async () => {
      const runs = await Promise.all(
        [many(130), [...many(130)].reverse()].map(async (candidates) => {
          const sent: string[][] = [];
          await scoreMatches("user", fakes(candidates, { generateStructured: batchAnswers(sent) }).deps);
          return sent;
        }),
      );
      assert.deepEqual(runs[0], runs[1]);
    });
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

  describe("stale matches", () => {
    // Matches scored before the user edited their experience: the profile's hash is now "after".
    const EDITED = { ...PROFILE, profile_hash: "after" };
    const stale = (id: string, previousScore: number): Candidate => ({ ...job(id), title: id, previous_score: previousScore });
    type Saved = { job_id: string; profile_hash: string | null };

    it("re-scores stale matches in place with the new details' hash, highest previous score first", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([], {
        loadProfile: async () => EDITED,
        loadStaleMatches: async () => [stale("low", 40), stale("high", 90)],
        generateStructured: batchAnswers(sent),
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.deepEqual(sent, [["high", "low"]]);
      assert.deepEqual(
        (calls.saved as Saved[]).map((row) => [row.job_id, row.profile_hash]),
        [
          ["high", "after"],
          ["low", "after"],
        ],
      );
    });

    it("re-scores stale matches before new jobs", async () => {
      const sent: string[][] = [];
      const { deps, calls } = fakes([{ ...job("new"), title: "new" }], {
        loadProfile: async () => EDITED,
        loadStaleMatches: async () => [stale("old", 70)],
        generateStructured: batchAnswers(sent),
      });
      await scoreMatches("user", deps);
      assert.deepEqual(sent, [["old", "new"]]);
      assert.deepEqual(calls.limits, [250]);
    });

    it("keeps the title that found a stale match when it's re-scored", async () => {
      const { deps, calls } = fakes([], {
        loadProfile: async () => EDITED,
        loadStaleMatches: async () => [{ ...stale("old", 70), matched_title: "engineer" }],
        generateStructured: batchAnswers([]),
      });
      await scoreMatches("user", deps);
      assert.deepEqual(
        (calls.saved as { job_id: string; matched_title: string }[]).map((row) => [row.job_id, row.matched_title]),
        [["old", "engineer"]],
      );
    });

    it("never copies a stale match's score to a posting with the same scoring key", async () => {
      const sent: string[][] = [];
      const { deps } = fakes([{ ...job("new"), title: "new", scoring_key: "shared" }], {
        loadProfile: async () => EDITED,
        loadScoredMatches: async () => [
          {
            job_id: "old",
            match_score: 88,
            gemini_reasons: ["Old"],
            gemini_checks: ["Old"],
            scored_at: AT,
            profile_hash: "before",
            title: "Engineer",
            company_name: "Acme",
            city: "Melbourne",
            state: "Victoria",
            raw_data: {},
          },
        ],
        generateStructured: batchAnswers(sent),
      });
      await scoreMatches("user", deps);
      assert.deepEqual(sent, [["new"]]);
    });

    it("leaves stale matches to the nightly run once an on-demand run has re-scored 3 times today", async () => {
      const claims: [string, number][] = [];
      const { deps, calls } = fakes([], {
        loadProfile: async () => EDITED,
        loadStaleMatches: async () => [stale("old", 70)],
        claimRescoreRun: async (_user, day, max) => {
          claims.push([day, max]);
          return false;
        },
      });
      const now = new Date("2026-12-03T14:00:00Z"); // 4 December in Sydney
      assert.deepEqual(await scoreMatches("user", deps, { onDemand: true, now }), { outcome: "nothing new", errors: [] });
      assert.deepEqual(claims, [["2026-12-04", 3]]);
      assert.equal(calls.requests, 0);
    });

    it("doesn't count or cap the nightly run", async () => {
      let claimed = false;
      const { deps, calls } = fakes([], {
        loadProfile: async () => EDITED,
        loadStaleMatches: async () => [stale("old", 70)],
        claimRescoreRun: async () => (claimed = true),
      });
      await scoreMatches("user", deps);
      assert.equal(claimed, false);
      assert.equal(calls.requests, 1);
    });
  });

  it("records whether the run finished without errors, but not for a run a changed profile stopped", async () => {
    const outcomes: boolean[] = [];
    const recordScoringOutcome = async (_user: string, ok: boolean) => void outcomes.push(ok);
    await scoreMatches("user", fakes([job("a")], { recordScoringOutcome }).deps);
    await scoreMatches("user", fakes([], { recordScoringOutcome }).deps);
    const failing = fakes([job("a")], {
      recordScoringOutcome,
      generateStructured: async () => {
        throw new Error("503");
      },
    });
    await scoreMatches("user", failing.deps);
    let loads = 0;
    const changing = fakes([job("a")], {
      recordScoringOutcome,
      loadProfile: async () => (loads++ === 0 ? PROFILE : { ...PROFILE, level: "senior" }),
    });
    assert.equal((await scoreMatches("user", changing.deps)).outcome, "profile changed");
    assert.deepEqual(outcomes, [true, true, false]);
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

  it("breaks ties from the stated requirements the notes show they meet, saving the raised score", async () => {
    const { deps, calls } = fakes([job("a")], {
      generateStructured: (async () => [
        {
          job: 0,
          score: 72,
          matches: [
            { note: MATCH, meets_requirement: true },
            { note: "Your Jest tests at Canva cover the unit testing their web team asks for", meets_requirement: true },
          ],
          checks: C(CHECK),
        },
      ]) as unknown as (typeof scoringDeps)["generateStructured"],
    });
    await scoreMatches("user", deps);
    assert.equal((calls.saved[0] as { match_score: number }).match_score, 74);
  });

  describe("notes that break a rule", () => {
    const scored = (matches: string[], checks: string[]) =>
      (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) throw new Error("unexpected rewrite");
        return [{ job: 0, score: 70, matches: M(...matches), checks: C(...checks) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];

    // An ad for the notes below to name.
    const advertised = (id: string) => ({
      ...job(id),
      raw_data: { description: "Our 2027 graduate intake builds in Go, Next.js and React, with Streamlit dashboards" },
    });

    it("sends no rewrite request when every note is fine, and strips labels", async () => {
      const { deps, calls } = fakes([advertised("a")], {
        generateStructured: scored(
          ["Eligibility: You finish at UNSW in 2027, inside their intake"],
          ["They want 3 years of Go, and you have 1 (eligibility)"],
        ),
      });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      const [row] = calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[];
      assert.deepEqual(row!.gemini_reasons, ["You finish at UNSW in 2027, inside their intake"]);
      assert.deepEqual(row!.gemini_checks, ["They want 3 years of Go, and you have 1"]);
    });

    it("never saves a broken note, and puts its rewrite back in its place in one request", async () => {
      const requests: { instruction: string; request: string }[] = [];
      const generateStructured = (async (_schema: unknown, instruction: string, request: string) => {
        requests.push({ instruction, request });
        if (requests.length === 1)
          return [
            {
              job: 0,
              score: 70,
              matches: M("Your React work aligned with their stack", "You built UniEats in Next.js"),
              checks: C("Check if you have Streamlit experience"),
            },
          ];
        return [
          { note: 0, text: "UniEats is built in React, the stack they use" },
          { note: 1, text: "Confirm whether you know Streamlit" }, // still breaks a rule, so dropped
        ];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(requests.length, 2);
      assert.match(requests[1]!.request, /^Job: Engineer at Acme\nOur 2027 graduate intake builds in Go/);
      assert.match(requests[1]!.request, /Note 0 \(match; uses "aligned", a banned word\): Your React work aligned/);
      assert.match(requests[1]!.request, /Note 1 \(check; asks them something/);
      const saved = calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[];
      assert.deepEqual(saved[0]!.gemini_reasons, ["You built UniEats in Next.js"]);
      // The only check, so its closest version stands in rather than leaving the card without one.
      assert.deepEqual(saved[0]!.gemini_checks, ["Check if you have Streamlit experience"]);
      assert.deepEqual(saved[1]!.gemini_reasons, ["UniEats is built in React, the stack they use", "You built UniEats in Next.js"]);
      // Its rewrite still breaks a rule, so the original stays.
      assert.deepEqual(saved[1]!.gemini_checks, ["Check if you have Streamlit experience"]);
    });

    it("keeps a card's only match in its closest acceptable version when the rewrite request fails", async () => {
      let n = 0;
      const generateStructured = (async () => {
        if (n++ === 0) return [{ job: 0, score: 70, matches: M("A robust fit"), checks: C("They want 3 years of Go, and you have 1") }];
        throw new Error("Gemini timed out");
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([job("a")], { generateStructured });
      const result = await scoreMatches("user", deps);
      assert.equal(result.outcome, "scored");
      assert.match(result.errors[0]!, /rewriting 1 notes: Gemini timed out/);
      assert.equal(calls.saved.length, 1);
      assert.deepEqual((calls.saved[0] as { gemini_reasons: string[] }).gemini_reasons, ["A solid fit"]);
    });

    it("drops a broken note whose rewrite fails when the card has another of its kind", async () => {
      let n = 0;
      const generateStructured = (async () => {
        if (n++ === 0)
          return [
            {
              job: 0,
              score: 70,
              matches: M("You built UniEats in Next.js", "You'd relocate to Sydney"),
              checks: C("They want Go, and you have TypeScript", "Travel to Perth is required"),
            },
          ];
        return [
          { note: 0, text: "Moving to Sydney works" },
          { note: 1, text: "" },
        ];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      await scoreMatches("user", deps);
      const last = calls.saved.at(-1) as { gemini_reasons: string[]; gemini_checks: string[] };
      assert.deepEqual(last.gemini_reasons, ["You built UniEats in Next.js"]);
      assert.deepEqual(last.gemini_checks, ["They want Go, and you have TypeScript"]);
    });

    it("never leaves a card without a match or a check, taking out only the banned clause", async () => {
      let n = 0;
      const generateStructured = (async () => {
        if (n++ === 0)
          return [
            {
              job: 0,
              score: 70,
              matches: M("UniEats is in React, the stack their team uses, and you're based in Sydney"),
              checks: C("They need Go for their API, and the job needs you to relocate"),
            },
          ];
        return [
          { note: 0, text: "" },
          { note: 1, text: "Relocating is needed" },
        ];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      await scoreMatches("user", deps);
      for (const row of calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[]) {
        assert.deepEqual(row.gemini_reasons, ["UniEats is in React, the stack their team uses"]);
        assert.deepEqual(row.gemini_checks, ["They need Go for their API"]);
      }
    });

    it("keeps a note repeated word for word across scoring keys: repetition is the prompt's job", async () => {
      const same = "You built UniEats in Next.js, the framework their 2027 graduate intake uses";
      let requests = 0;
      const generateStructured = (async () => {
        requests++;
        return [0, 1, 2].map((job) => ({ job, score: 80 - job, matches: M(same), checks: C("They want 3 years of Go, and you have 1") }));
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes(["a", "b", "c"].map(advertised), { generateStructured });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.equal(requests, 1);
      const last = new Map((calls.saved as { job_id: string; gemini_reasons: string[] }[]).map((row) => [row.job_id, row.gemini_reasons]));
      assert.deepEqual(Object.fromEntries(last), { a: [same], b: [same], c: [same] });
    });

    it("holds a check about a requirement they meet and puts a genuine gap in its place", async () => {
      const met = "Their sites need a QLD electrical licence, and your resume lists your QLD Electrical Licence";
      const gap = "Streamlit is listed for their dashboards, and it isn't on your resume";
      const requests: string[] = [];
      const generateStructured = (async (_schema: unknown, _instruction: string, request: string) => {
        requests.push(request);
        if (requests.length === 1)
          return [
            {
              job: 0,
              score: 76,
              matches: M(MATCH),
              checks: [
                { note: met, resume_shows: "yes" },
                { note: CHECK, resume_shows: "no" },
              ],
            },
          ];
        return [{ note: 0, text: gap }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      assert.deepEqual(await scoreMatches("user", deps), { outcome: "scored", errors: [] });
      assert.match(requests[1]!, /Note 0 \(check; names a requirement their resume shows they meet/);
      const saved = calls.saved as { match_score: number; gemini_checks: string[] }[];
      assert.deepEqual(saved[0]!.gemini_checks, [CHECK]);
      assert.deepEqual(saved[1]!.gemini_checks, [gap, CHECK]);
      // The requirement they meet still counts towards the tie-break.
      assert.equal(saved[1]!.match_score, 77);
    });

    it("holds a penultimate-or-final-year check for a student in that year, whatever its label", async () => {
      const stage = "They require you to be in your penultimate or final year of study, and your resume does not state your current year";
      const generateStructured = (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) return [{ note: 0, text: stage }];
        return [{ job: 0, score: 76, matches: M(MATCH), checks: C(stage, CHECK) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const finishing = `Bachelor of Computer Science, UNSW (expected ${new Date().getFullYear() + 1})`;
      const { deps, calls } = fakes([advertised("a")], {
        generateStructured,
        loadLatestResumeProfile: async () => ({ ...RESUME, education: [finishing] }),
      });
      await scoreMatches("user", deps);
      for (const row of calls.saved as { gemini_checks: string[] }[]) assert.deepEqual(row.gemini_checks, [CHECK]);
    });

    it("shows no check rather than a year-of-study rule a student meets when it was the card's only check", async () => {
      const stage = "It's open to students in their penultimate or final year of study, and your resume doesn't state your year";
      const generateStructured = (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) throw new Error("Gemini timed out");
        return [{ job: 0, score: 76, matches: M(MATCH), checks: C(stage) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const finishing = `Bachelor of Computer Science, UNSW (expected ${new Date().getFullYear() + 1})`;
      const { deps, calls } = fakes([advertised("a")], {
        generateStructured,
        loadLatestResumeProfile: async () => ({ ...RESUME, education: [finishing] }),
      });
      await scoreMatches("user", deps);
      assert.ok(calls.saved.length > 0);
      for (const row of calls.saved as { gemini_reasons: string[]; gemini_checks: string[] }[]) {
        assert.deepEqual(row.gemini_checks, []);
        assert.deepEqual(row.gemini_reasons, [MATCH]);
      }
    });

    it("doesn't cap a student's score for a year-of-study rule they meet", async () => {
      const stage = "They require students in their final 2 years of study, and your resume doesn't state your year";
      const generateStructured = (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) return [];
        return [{ job: 0, score: 82, matches: M(MATCH), checks: C(stage, CHECK) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const finishing = `Bachelor of Computer Science, UNSW (expected ${new Date().getFullYear() + 1})`;
      const { deps, calls } = fakes([advertised("a")], {
        generateStructured,
        loadLatestResumeProfile: async () => ({ ...RESUME, education: [finishing] }),
      });
      await scoreMatches("user", deps);
      assert.ok((calls.saved as { match_score: number }[]).every((row) => row.match_score > 70));
    });

    it("holds a check that says in its own words they meet it, whatever its label", async () => {
      const generateStructured = (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) return [{ note: 0, text: "They require a QLD electrical licence, which you have" }];
        return [{ job: 0, score: 76, matches: M(MATCH), checks: C("They require a QLD electrical licence, which you have", CHECK) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      await scoreMatches("user", deps);
      for (const row of calls.saved as { gemini_checks: string[] }[]) assert.deepEqual(row.gemini_checks, [CHECK]);
    });

    it("costs one request per 50 jobs, and one rewrite, for a run that needs a rewrite", async () => {
      let requests = 0;
      const generateStructured = (async (_schema: unknown, instruction: string, request: string) => {
        requests++;
        if (instruction.startsWith("You fix notes")) return [];
        const count = [...request.matchAll(/^Job (\d+):/gm)].length;
        return Array.from({ length: count }, (_, i) => ({
          job: i,
          score: 50,
          matches: M("Your skills align with theirs"),
          checks: C("They want Go"),
        }));
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps } = fakes(many(300), { generateStructured });
      await scoreMatches("user", deps);
      assert.equal(requests, 7);
    });
  });
});

describe("candidateDetails", () => {
  const profile = {
    wanted_roles: ["Software Engineer"],
    city: null,
    state: null,
    level: "entry" as const,
    education: ["Bachelor of Computer Science, UNSW (expected 2027)"],
    experience: [
      { title: "Intern", company: "Canva", start: "Dec 2025", end: "Feb 2026", highlights: ["Built a dashboard", "Wrote tests"] },
    ],
    projects: [{ name: "", description: "UniEats: a meal deal finder", tools: [] }],
  };
  const parsed = {
    summary: "Computer science student",
    city: "Sydney",
    state: "New South Wales",
    level: "entry" as const,
    years_experience: 0,
    suggested_roles: ["Frontend Developer"],
    skills: ["React"],
    experience: [{ title: "Old", company: null, start: null, end: null, highlights: [] }],
    education: ["Old degree"],
    projects: [],
  };

  it("scores the details the user confirmed, with the parse's summary and skills", () => {
    const details = candidateDetails(profile, parsed)!;
    assert.deepEqual(details.experience, profile.experience);
    assert.deepEqual(details.education, profile.education);
    assert.deepEqual(details.projects, profile.projects);
    assert.equal(details.summary, "Computer science student");
    assert.deepEqual(details.skills, ["React"]);
  });

  it("scores a profile filled in without a resume", () => {
    const details = candidateDetails(profile, null)!;
    assert.equal(details.summary, "");
    assert.deepEqual(details.skills, []);
    assert.deepEqual(details.education, profile.education);
  });

  it("falls back to the parse for a profile confirmed before it had details, and gives up without either", () => {
    const old = { ...profile, education: null, experience: null, projects: null };
    assert.deepEqual(candidateDetails(old, parsed)!.education, ["Old degree"]);
    assert.equal(candidateDetails(old, null), null);
  });
});
