import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { embedProfile, embedTitles, titleEmbeddingDeps } from "../../ai/embeddings/embeddings.js";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import { saveRetryPacing } from "../../shared/retrySave.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { describeShortlist, pickFill, scoreMatches, scoringDeps } from "../scoreMatches.js";
import type { FillCandidate, Shortlist, ShortlistArgs, ShortlistedJob } from "../shortlist.js";
import { candidateFacts } from "../factChecks.js";
import { readMatchFormula } from "../matchFormula.js";
import type { SavedMatch } from "../../../../database/queries/matches.js";

process.env.GEMINI_API_KEY ||= "test-key";

const NOW = new Date("2026-12-04T00:00:00.000Z");
const PROFILE = {
  wanted_roles: ["Registered Nurse", " midwife "],
  level: "entry",
  education: ["Bachelor of Nursing, Deakin University (2025)"],
  experience: [{ title: "Assistant in Nursing", company: "Epworth", start: "2024", end: null, highlights: ["Cared for patients"] }],
  projects: [],
  profile_hash: null as string | null,
  last_scoring_ok: true,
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
const HASH = profileHash(profileText(profileDetails({ ...PROFILE, level: "entry" }, RESUME)));
// Weights and adjustments as the setting gives them, so the scores below don't move when the defaults are calibrated.
const SETTING = {
  margin: 0.05,
  floor: 0.8,
  titleWeight: 0.6,
  resumeWeight: 0.4,
  resumePct: 3,
  topN: 40,
  levelFits: 5,
  levelOneAbove: -10,
  levelTwoAbove: -25,
  credentialCap: 40,
  windowCap: 35,
  citizenshipCap: 35,
};

const job = (job_id: string, over: Partial<ShortlistedJob> = {}): ShortlistedJob => ({
  job_id,
  title_fit: 1,
  resume_fit: 0.5,
  matched_title: "registered nurse",
  by_title: true,
  by_resume: false,
  facts: {},
  ...over,
});
// a: the best nurse title; d: a midwife title halfway to its best, whose ad is the user's best; r: found by its ad
// only, matched to the role nearest its title.
const JOBS = [
  job("a"),
  job("d", { title_fit: 0.5, resume_fit: 1, matched_title: "midwife", by_resume: true }),
  job("r", { title_fit: 0, resume_fit: 0.8, by_title: false, by_resume: true }),
];
const STATS: Shortlist["stats"] = {
  roles: [
    { title: "registered nurse", best: 0.92, cutoff: 0.87 },
    { title: "midwife", best: 0.84, cutoff: 0.8 },
  ],
  ads: 900,
  resumePlaces: 27,
  resumeLow: 0.55,
  resumeHigh: 0.75,
  toFill: 0,
};
// As saved by an earlier run with this profile: a, d and r grade 79, 70 and 35 with SETTING.
const saved = (job_id: string, match_score: number, over: Partial<SavedMatch> = {}): SavedMatch => ({
  job_id,
  match_score,
  matched_title: "registered nurse",
  profile_hash: HASH,
  applied_at: null,
  ...over,
});

// Database and embedding stand-ins.
function fakes(over: Partial<typeof scoringDeps> = {}) {
  const calls = {
    embeddedProfiles: [] as string[],
    savedHashes: [] as string[],
    shortlistArgs: [] as ShortlistArgs[],
    saved: [] as Record<string, unknown>[][],
    deleted: [] as string[][],
    shortlist: [] as number[],
    outcomes: [] as boolean[],
  };
  const deps: typeof scoringDeps = {
    loadProfile: async () => PROFILE,
    loadLatestResumeProfile: async () => RESUME,
    embedProfile: async (text) => {
      calls.embeddedProfiles.push(text);
      return "[0.1]";
    },
    saveProfileEmbedding: async (_userId, _embedding, hash) => {
      calls.savedHashes.push(hash);
    },
    embedTitles: async () => ({ embedded: 0, errors: [], quotaReached: false }),
    loadFormula: async () => SETTING,
    loadShortlist: async (args) => {
      calls.shortlistArgs.push(args);
      return { stats: STATS, jobs: JOBS, fill: [], fillLimit: 0 };
    },
    loadUserMatches: async () => [],
    saveShortlistSize: async (_userId, size) => {
      calls.shortlist.push(size);
    },
    saveMatches: async (rows) => {
      calls.saved.push(rows as Record<string, unknown>[]);
      return null;
    },
    deleteUnappliedMatches: async (_userId, ids) => {
      calls.deleted.push(ids);
    },
    loadExistingJobIds: async (ids) => new Set(ids),
    recordScoringOutcome: async (_userId, ok) => {
      calls.outcomes.push(ok);
    },
    ...over,
  };
  return { deps, calls };
}

const scores = (rows: Record<string, unknown>[]) => Object.fromEntries(rows.map((row) => [row.job_id, row.match_score]));

describe("scoreMatches", () => {
  it("grades every shortlisted job, saving score, title, profile hash and time", async () => {
    const { deps, calls } = fakes();
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, saved: 3, removed: 0, errors: [] });
    assert.deepEqual(calls.shortlist, [3]);
    assert.deepEqual(calls.saved[0]![0], {
      user_id: "u1",
      job_id: "a",
      match_score: 79, // 5 + 93 * (0.6 * 1 + 0.4 * 0.5)
      matched_title: "registered nurse",
      profile_hash: HASH,
      scored_at: NOW.toISOString(),
    });
    // d: 5 + 93 * (0.6 * 0.5 + 0.4 * 1); r, found by its ad only: 5 + 93 * 0.4 * 0.8.
    assert.deepEqual(scores(calls.saved[0]!), { a: 79, d: 70, r: 35 });
    assert.deepEqual(calls.outcomes, [true]);
  });

  it("asks for the shortlist of the user's normalised roles, with the formula's cutoffs and resume route", async () => {
    const { deps, calls } = fakes();
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.shortlistArgs.length, 1);
    const { userId, roles, useProfile, formula } = calls.shortlistArgs[0]!;
    assert.deepEqual({ userId, roles, useProfile }, { userId: "u1", roles: ["registered nurse", "midwife"], useProfile: true });
    assert.deepEqual(
      { margin: formula.margin, floor: formula.floor, resumePct: formula.resumePct, topN: formula.topN },
      { margin: 0.05, floor: 0.8, resumePct: 3, topN: 40 },
    );
  });

  it("embeds a changed profile once, as a query of its text without the summary or highlights, and saves its hash", async () => {
    const { deps, calls } = fakes();
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.embeddedProfiles.length, 1);
    assert.doesNotMatch(calls.embeddedProfiles[0]!, /permanent resident|Cared for patients/);
    assert.deepEqual(calls.savedHashes, [HASH]);

    const unchanged = fakes({ loadProfile: async () => ({ ...PROFILE, profile_hash: HASH }) });
    await scoreMatches("u1", unchanged.deps, { now: NOW });
    assert.deepEqual(unchanged.calls.embeddedProfiles, []);
    assert.equal(unchanged.calls.shortlistArgs[0]!.useProfile, true);
  });

  it("embeds again a profile whose embedding is from before profiles were embedded as queries", async () => {
    const { createHash } = await import("node:crypto");
    const text = profileText(profileDetails({ ...PROFILE, level: "entry" }, RESUME));
    const oldHash = createHash("sha256").update(text).digest("hex");
    const { deps, calls } = fakes({ loadProfile: async () => ({ ...PROFILE, profile_hash: oldHash }) });
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.embeddedProfiles.length, 1);
  });

  it("grades as if no job had an ad, saved with no hash, when the profile can't be embedded", async () => {
    const { deps, calls } = fakes({
      embedProfile: async () => {
        throw new Error("Gemini is down");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their profile failed: Gemini is down"]);
    assert.equal(calls.shortlistArgs[0]!.useProfile, false);
    assert.equal(calls.saved[0]![0]!.profile_hash, null);
    assert.deepEqual(calls.outcomes, [false]);
  });

  it("saves only the matches new or graded differently, and deletes those off the shortlist the user didn't apply to", async () => {
    const { deps, calls } = fakes({
      loadUserMatches: async () => [
        saved("a", 79),
        saved("d", 65, { matched_title: "midwife" }), // graded differently
        saved("r", 35, { profile_hash: "old" }), // graded with another profile
        saved("gone", 50),
        saved("applied", 50, { applied_at: "2026-12-01T00:00:00Z" }),
      ],
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, saved: 2, removed: 1, errors: [] });
    assert.deepEqual(scores(calls.saved[0]!), { d: 70, r: 35 });
    assert.deepEqual(calls.deleted, [["gone"]]);
  });

  it("saves nothing and deletes nothing when every match already has this run's grade", async () => {
    const { deps, calls } = fakes({
      loadProfile: async () => ({ ...PROFILE, profile_hash: HASH }),
      loadUserMatches: async () => [saved("a", 79), saved("d", 70, { matched_title: "midwife" }), saved("r", 35)],
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "nothing new", graded: 3, saved: 0, removed: 0, errors: [] });
    assert.deepEqual(calls.saved, []);
    assert.deepEqual(calls.deleted, []);
    assert.deepEqual(calls.shortlist, [3]);
    assert.deepEqual(calls.outcomes, [true]);
  });

  it("caps and moves scores by the job's facts against the profile", async () => {
    const { deps, calls } = fakes({
      loadShortlist: async () => ({
        stats: STATS,
        jobs: [
          job("a", { facts: { credentials: ["security_clearance"] } }),
          job("d", { facts: { citizenship: "citizen" } }),
          job("c", { facts: { seniority: "senior" } }),
        ],
        fill: [],
        fillLimit: 0,
      }),
    });
    await scoreMatches("u1", deps, { now: NOW });
    // Each grades 79.4 before its facts. a: a clearance they don't show, scaled under the cap of 40 (40 * 79.4 / 98);
    // d: a permanent resident where only citizens may apply, scaled under 35; c: two levels above entry, 25 down.
    assert.deepEqual(scores(calls.saved[0]!), { a: 32, d: 28, c: 54 });
  });

  it("uses the formula's defaults when the setting can't be loaded", async () => {
    const { deps, calls } = fakes({
      loadFormula: async () => {
        throw new Error("503");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["loading the formula failed: 503"]);
    assert.equal(calls.saved[0]!.length, 3);
  });

  it("follows the match_formula setting's weights", async () => {
    const { deps, calls } = fakes({ loadFormula: async () => ({ ...SETTING, titleWeight: 0, resumeWeight: 1 }) });
    await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(scores(calls.saved[0]!), { a: 52, d: 98, r: 79 });
  });

  it("saves and deletes nothing when the shortlist can't be loaded, and counts the run as not finished", async () => {
    const { deps, calls } = fakes({
      loadShortlist: async () => {
        throw new Error("connection refused");
      },
      loadUserMatches: async () => [saved("gone", 50)],
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["loading their shortlist failed: connection refused"]);
    assert.deepEqual(calls.saved, []);
    assert.deepEqual(calls.deleted, []);
    assert.deepEqual(calls.outcomes, [false]);
  });

  it("scores nothing without a confirmed profile, and counts the run as not finished", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => null });
    assert.equal((await scoreMatches("u1", deps, { now: NOW })).outcome, "nothing to score");
    assert.deepEqual(calls.shortlistArgs, []);
    assert.deepEqual(calls.outcomes, [false]);
  });

  it("leaves out jobs deleted while it graded", async () => {
    saveRetryPacing.wait = async () => {};
    const { deps, calls } = fakes({
      saveMatches: async (rows) => {
        calls.saved.push(rows as Record<string, unknown>[]);
        return rows.some((row) => (row as { job_id: string }).job_id === "d")
          ? 'violates foreign key constraint "job_matches_job_id_fkey"'
          : null;
      },
      loadExistingJobIds: async (ids) => new Set(ids.filter((id) => id !== "d")),
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, saved: 2, removed: 0, errors: [] });
    assert.deepEqual(
      calls.saved.at(-1)!.map((row) => row.job_id),
      ["a", "r"],
    );
  });
});

describe("describeShortlist", () => {
  it("names each role's best and cutoff, the resume anchors and how each route filled the list", () => {
    const applied = job("x", { by_title: false, by_resume: false });
    assert.equal(
      describeShortlist({ stats: STATS, jobs: [...JOBS, applied], fill: [], fillLimit: 0 }, 2),
      '6 shortlisted (2 by title, 1 by resume only, 2 to reach the minimum, 1 applied); "registered nurse" best 0.920 cutoff 0.870, ' +
        '"midwife" best 0.840 cutoff 0.800; 900 ads, resume fits from 0.550 to 0.750',
    );
    assert.equal(
      describeShortlist(
        {
          stats: { ...STATS, roles: [{ title: "astronaut", best: null, cutoff: null }], ads: 0, resumeLow: null, resumeHigh: null },
          jobs: [],
          fill: [],
          fillLimit: 0,
        },
        0,
      ),
      '0 shortlisted (0 by title, 0 by resume only, 0 to reach the minimum, 0 applied); "astronaut" best none cutoff none; ' +
        "0 ads, resume fits from none to none",
    );
  });
});

const candidate = (job_id: string, base: number, over: Partial<FillCandidate> = {}): FillCandidate => ({
  ...job(job_id, { by_title: false, title_fit: 0, resume_fit: (base - 5) / 93 / 0.4 }),
  has_ad: true,
  base,
  ...over,
});

describe("pickFill", () => {
  const formula = readMatchFormula(SETTING);
  const facts = candidateFacts(profileDetails({ ...PROFILE, level: "entry" }, RESUME));
  const list = (fill: FillCandidate[], toFill: number, fillLimit: number): Shortlist => ({
    stats: { ...STATS, toFill },
    jobs: JOBS,
    fill,
    fillLimit,
  });

  it("takes the best candidates by final score, a capped or senior job below those its facts don't pull down", () => {
    const fill = [
      candidate("capped", 60, { facts: { credentials: ["security_clearance"] } }),
      candidate("senior", 58, { facts: { seniority: "senior" } }),
      candidate("plain", 50),
      candidate("low", 40),
    ];
    const picked = pickFill(list(fill, 2, 6), formula, facts, NOW);
    assert.deepEqual(
      picked.jobs.map((j) => j.job_id),
      ["plain", "low"],
    );
    assert.equal(picked.exact, true, "every other open job was loaded");
  });

  it("takes jobs with ads before jobs without", () => {
    const fill = [candidate("ad", 30), candidate("noad", 80, { has_ad: false })];
    assert.deepEqual(
      pickFill(list(fill, 1, 2), formula, facts, NOW).jobs.map((j) => j.job_id),
      ["ad"],
    );
  });

  it("isn't sure of its picks when a job past the candidates could still score higher", () => {
    const fill = [candidate("a", 60), candidate("b", 58, { facts: { seniority: "senior" } })];
    assert.equal(pickFill(list(fill, 2, 2), formula, facts, NOW).exact, false, "b scores 33; one past it could score 58 + 5");
    assert.equal(pickFill(list([candidate("a", 60), candidate("b", 40)], 1, 2), formula, facts, NOW).exact, true, "60 > 40 + 5");
  });

  it("takes nothing when the routes fill the minimum", () => {
    assert.deepEqual(pickFill(list([], 0, 0), formula, facts, NOW), { jobs: [], exact: true });
  });
});

describe("scoreMatches with the minimum shortlist", () => {
  it("fills the list from the candidates, loading more when it can't be sure of its picks", async () => {
    const pools: number[] = [];
    const { deps, calls } = fakes({
      loadShortlist: async (args) => {
        pools.push(args.fillPool!);
        const fill =
          args.fillPool! > 250
            ? [candidate("f1", 60), candidate("f2", 50, { facts: { seniority: "senior" } }), candidate("f3", 45), candidate("f4", 10)]
            : [candidate("f1", 60), candidate("f2", 50, { facts: { seniority: "senior" } })];
        return { stats: { ...STATS, toFill: 2 }, jobs: JOBS, fill, fillLimit: fill.length }; // more open jobs past these
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(pools, [250, 2000], "the first pool's picks could be beaten, the second's can't");
    assert.equal(result.graded, 5);
    assert.deepEqual(calls.shortlist, [5]);
    assert.deepEqual(Object.keys(scores(calls.saved[0]!)).sort(), ["a", "d", "f1", "f3", "r"]);
  });
});

describe("scoreMatches and Gemini", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("sends Gemini embedding requests only, never a generation request", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      urls.push(url);
      return mockFetch(url, init);
    }) as typeof fetch;
    // The real embedding calls, with the database stand-ins: every title is new, and so is the profile.
    const { deps } = fakes({
      embedProfile: (text) => embedProfile(text),
      embedTitles: (titles) =>
        embedTitles(titles, { ...titleEmbeddingDeps, loadCustomTitles: async () => new Set(), saveCustomTitles: async () => {} }),
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, []);
    assert.equal(result.graded, 3);
    assert.ok(urls.length >= 2, "the profile and the titles are embedded");
    assert.ok(
      urls.every((url) => /:(batchEmbedContents|embedContent)\b/.test(url)),
      urls.join("\n"),
    );
  });
});
