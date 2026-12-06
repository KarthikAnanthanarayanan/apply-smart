import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import { candidateFacts } from "../factChecks.js";
import { MATCH_FORMULA, MODEL } from "../matchFormula.js";
import { roleSummaries } from "../userRoles.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { describe as describeRun, scoreMatches, scoringDeps, scoringRoles, type RunEvent } from "../scoreMatches.js";
import { scoringKey, type ScoredState, type ScoringArgs, type ScoringStats } from "../shortlist.js";

process.env.GEMINI_API_KEY ||= "test-key";

const NOW = new Date("2026-12-04T00:00:00.000Z");
const PROFILE = {
  wanted_roles: ["Registered Nurse", " midwife ", "registered nurse"],
  level: "entry",
  education: [{ qualification: "Bachelor of Nursing", institution: "Deakin University", graduation_year: 2025, completed: true }],
  experience: [{ title: "Assistant in Nursing", company: "Epworth", start: "2024-02", end: null, highlights: ["Cared for patients"] }],
  projects: [],
  profile_hash: null as string | null,
};
const RESUME: ResumeProfile = {
  summary: "Graduate nurse, Australian permanent resident.",
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Registered Nurse"],
  skills: ["AHPRA registration", "Patient care"],
  experience: [],
  education: [],
  projects: [],
};
const DETAILS = profileDetails({ ...PROFILE, level: "entry" }, RESUME);
const HASH = profileHash(profileText(DETAILS));
const SUMMARIES = roleSummaries(PROFILE.wanted_roles, candidateFacts(DETAILS, NOW));
const SAVED = { ...PROFILE, role_summaries: SUMMARIES, profile_hash: HASH };
const STATS: ScoringStats = {
  best: [0.92, 0.84],
  ads: 900,
  resumeMean: 0.6,
  resumeSd: 0.03,
  overCutoff: 2,
  yours: 3,
  applied: 1,
  saved: 3,
  removed: 0,
};

// Database stand-ins.
function fakes(over: Partial<typeof scoringDeps> = {}) {
  const calls = { scored: [] as ScoringArgs[], changed: [] as ScoredState[], states: [] as (ScoredState | null)[], formulaReads: 0 };
  const deps: typeof scoringDeps = {
    loadFormula: async () => {
      calls.formulaReads++;
      return MATCH_FORMULA;
    },
    loadProfile: async () => SAVED,
    loadLatestResumeProfile: async () => RESUME,
    countScorable: async () => 900,
    scoreAndSave: async (args) => {
      calls.scored.push(args);
      return STATS;
    },
    scoreChanged: async (_args, state) => {
      calls.changed.push(state);
      return { ...STATS, at: "2026-12-05T00:00:00.000Z" };
    },
    loadScoredState: async () => null,
    saveScoredState: async (_userId, state) => {
      calls.states.push(state);
    },
    ...over,
  };
  return { deps, calls };
}

describe("scoreMatches", () => {
  it("scores every job in one run with the user's normalised roles and saved summaries, grade, stage and the trained model", async () => {
    const { deps, calls } = fakes();
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", stats: STATS, errors: [] });
    assert.equal(calls.scored.length, 1);
    const { roles, formula, ...args } = calls.scored[0]!;
    assert.deepEqual(
      roles.map((role) => [role.title, role.summary]),
      [
        ["registered nurse", "Role: registered nurse. Field: health. Level: junior."],
        ["midwife", "Role: midwife. Field: health. Level: junior."],
      ],
    );
    assert.equal(args.userId, "u1");
    assert.equal(args.useProfile, true);
    assert.equal(args.grade, 1, "entry with a year of experience: junior");
    assert.equal(args.stage, "graduated");
    assert.equal(args.experienced, false, "junior with a year of experience");
    assert.equal(formula, MATCH_FORMULA);
    assert.equal(formula.startingPoint, MODEL.startingPoint);
  });

  it("counts a user as experienced, past graduate programs, from mid-level or more than 2 years' experience", async () => {
    const experienced = async (resume: Partial<ResumeProfile>, level = "entry") => {
      const { deps, calls } = fakes({
        loadProfile: async () => ({ ...SAVED, level }),
        loadLatestResumeProfile: async () => ({ ...RESUME, ...resume }),
      });
      await scoreMatches("u1", deps, { now: NOW });
      return calls.scored[0]!.experienced;
    };
    assert.equal(await experienced({ years_experience: 2 }), false);
    assert.equal(await experienced({ years_experience: 3 }), true);
    assert.equal(await experienced({ years_experience: 0 }, "mid"), true);
  });

  it("scores with another formula when one is being measured", async () => {
    const { deps, calls } = fakes();
    const other = { ...MATCH_FORMULA, startingPoint: -20 };
    await scoreMatches("u1", deps, { now: NOW, formula: other });
    assert.equal(calls.scored[0]!.formula, other);
    assert.equal(calls.formulaReads, 0, "the model in use isn't read");
  });

  it("reads the model in use once a run, so every job in it is graded by one version", async () => {
    const { deps, calls } = fakes();
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.formulaReads, 1);
  });

  it("gives a role whose summary isn't worked out no summary, and still scores", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => ({ ...SAVED, role_summaries: [SUMMARIES[0], null, null] }) });
    await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(
      calls.scored[0]!.roles.map((role) => role.summary),
      [SUMMARIES[0], null],
    );
  });

  it("uses the profile's saved embedding, even one of text the profile has since lost, and none without one", async () => {
    const stale = fakes({ loadProfile: async () => ({ ...SAVED, profile_hash: "older" }) });
    await scoreMatches("u1", stale.deps, { now: NOW });
    assert.equal(stale.calls.scored[0]!.useProfile, true);
    const none = fakes({ loadProfile: async () => ({ ...SAVED, profile_hash: null }) });
    await scoreMatches("u1", none.deps, { now: NOW });
    assert.equal(none.calls.scored[0]!.useProfile, false);
  });

  it("tells the run's start, then each batch of Yours saved and how far it's got", async () => {
    const kept = (id: string, inYours = true) => ({ id, score: 50, inYours });
    const { deps } = fakes({
      scoreAndSave: async (_args, onSaved) => {
        await onSaved({ scored: 880, saved: [kept("a"), kept("b")], found: 2 });
        await onSaved({ scored: 880, saved: [kept("c"), kept("applied", false)], found: 4 });
        await onSaved({ scored: 880, saved: [kept("applied too", false)], found: 5 });
        return STATS;
      },
    });
    const events: RunEvent[] = [];
    await scoreMatches("u1", deps, { now: NOW, onEvent: (event) => events.push(event) });
    assert.deepEqual(events, [
      { kind: "progress", scored: 0, total: 900, found: 0 },
      { kind: "saved", jobIds: ["a", "b"] },
      { kind: "progress", scored: 880, total: 880, found: 2 },
      { kind: "saved", jobIds: ["c"] },
      { kind: "progress", scored: 880, total: 880, found: 3 },
      { kind: "progress", scored: 880, total: 880, found: 3 },
    ]);
  });

  it("reports a failed scoring statement, so the queue tries the run again", async () => {
    const { deps } = fakes({
      scoreAndSave: async () => {
        throw new Error("statement timeout");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", stats: null, errors: ["scoring failed: statement timeout"] });
  });

  it("leaves a full run's key, read time and averages for the nightly runs after it", async () => {
    const { deps, calls } = fakes();
    deps.scoreAndSave = async (args) => (calls.scored.push(args), { ...STATS, at: NOW.toISOString() });
    await scoreMatches("user-1", deps, { now: NOW });
    const state = calls.states.at(-1)!;
    assert.equal(state.key, scoringKey(calls.scored[0]!));
    assert.equal(state.at, NOW.toISOString());
    assert.deepEqual([state.resumeMean, state.resumeSd], [STATS.resumeMean, STATS.resumeSd]);
  });

  it("grades only the changed jobs on a nightly run with the last full run's key, and every job when anything changed", async () => {
    const full = fakes();
    full.deps.scoreAndSave = async (args) => (full.calls.scored.push(args), { ...STATS, at: NOW.toISOString() });
    await scoreMatches("user-1", full.deps, { now: NOW });
    const state = full.calls.states.at(-1)!;

    const same = fakes({ loadScoredState: async () => state });
    await scoreMatches("user-1", same.deps, { now: NOW, nightly: true });
    assert.deepEqual([same.calls.scored.length, same.calls.changed.length], [0, 1]);
    assert.equal(same.calls.states.at(-1)!.at, "2026-12-05T00:00:00.000Z");

    const onDemand = fakes({ loadScoredState: async () => state });
    await scoreMatches("user-1", onDemand.deps, { now: NOW });
    assert.deepEqual([onDemand.calls.scored.length, onDemand.calls.changed.length], [1, 0]);

    const newModel = fakes({ loadScoredState: async () => state });
    await scoreMatches("user-1", newModel.deps, {
      now: NOW,
      nightly: true,
      formula: { ...MATCH_FORMULA, cutoff: MATCH_FORMULA.cutoff + 1 },
    });
    assert.deepEqual([newModel.calls.scored.length, newModel.calls.changed.length], [1, 0]);
  });

  it("scores nothing without a confirmed profile", async () => {
    for (const profile of [null, { ...SAVED, wanted_roles: [], role_summaries: [] }]) {
      const { deps, calls } = fakes({ loadProfile: async () => profile });
      assert.equal((await scoreMatches("u1", deps, { now: NOW })).outcome, "nothing to score");
      assert.deepEqual(calls.scored, []);
    }
  });
});

describe("scoringRoles", () => {
  it("keeps each role in the user's order, an intern title beside its plain one", () => {
    const roles = scoringRoles(["Software Engineer Intern", "Software Engineer", "Data Analyst"], ["a", "b", "c"]);
    assert.deepEqual(
      roles.map((role) => [role.title, role.summary]),
      [
        ["software engineer intern", "a"],
        ["software engineer", "b"],
        ["data analyst", "c"],
      ],
    );
  });

  it("drops blanks and repeats, keeping the user's first wording's summary", () => {
    const roles = scoringRoles([" Data  Analyst", "", "data analyst"], ["first", null, "second"]);
    assert.deepEqual(
      roles.map((role) => [role.title, role.summary]),
      [["data analyst", "first"]],
    );
  });
});

describe("describe", () => {
  it("counts Yours, the jobs at the cutoff, applied, saved and removed, and names each role's best and the user's ads", () => {
    const roles = scoringRoles(["Registered Nurse", "Astronaut"], [SUMMARIES[0]!, null]);
    assert.equal(
      describeRun({ ...STATS, best: [0.92, null] }, roles),
      '3 in Yours (2 at the cutoff or more), 1 applied to; 3 saved, 0 removed; "registered nurse" best 0.920, ' +
        '"astronaut" best none; 900 ads, resume similarity mean 0.600 sd 0.030',
    );
  });
});

describe("scoreMatches and Gemini", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("sends Gemini nothing: a run is SQL with the trained weights", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      urls.push(url);
      return mockFetch(url, init);
    }) as typeof fetch;
    // A profile whose embedding is stale and a role without a summary: neither is embedded by the run.
    const { deps, calls } = fakes({ loadProfile: async () => ({ ...SAVED, profile_hash: "older", role_summaries: [null, null, null] }) });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, []);
    assert.equal(calls.scored.length, 1);
    assert.deepEqual(urls, []);
  });

  it("imports no embedding or Gemini code", () => {
    const source = readFileSync(new URL("../scoreMatches.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /ai\/(embeddings|llm)\//);
  });
});
