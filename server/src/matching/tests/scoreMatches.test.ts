import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  embedProfile,
  embedRoleSummaries,
  embedTitles,
  roleSummaryEmbeddingDeps,
  titleEmbeddingDeps,
} from "../../ai/embeddings/embeddings.js";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import { saveRetryPacing } from "../../shared/retrySave.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { describeShortlist, scoreMatches, scoringDeps } from "../scoreMatches.js";
import type { Shortlist, ShortlistArgs, ShortlistedJob } from "../shortlist.js";
import { DEFAULT_MATCH_FORMULA } from "../matchFormula.js";
import type { SavedMatch } from "../../../../database/queries/matches.js";

process.env.GEMINI_API_KEY ||= "test-key";

const NOW = new Date("2026-12-04T00:00:00.000Z");
const PROFILE = {
  wanted_roles: ["Registered Nurse", " midwife "],
  level: "entry",
  education: ["Bachelor of Nursing, Deakin University (2025)"],
  experience: [
    {
      title: "Assistant in Nursing",
      company: "Epworth",
      start: "2024",
      end: null,
      highlights: ["Cared for patients"],
    },
  ],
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
const HASH = profileHash(profileText(profileDetails({ ...PROFILE, level: "entry" }, RESUME)));
// The model as the setting gives it: the run passes it to the shortlist SQL, which works out each job's p.
const SETTING = { ...DEFAULT_MATCH_FORMULA, intercept: -20, weights: { ...DEFAULT_MATCH_FORMULA.weights, roleMatch: 22 }, minYours: 3 };

const job = (job_id: string, p: number, over: Partial<ShortlistedJob> = {}): ShortlistedJob => ({
  job_id,
  p,
  role_match: 0.9,
  role_match_gap: 0,
  fit_z: 0,
  has_ad: true,
  title_word_overlap: 1,
  role_summary_match: 0.9,
  field_match: true,
  level_gap: null,
  in_yours: true,
  facts: {},
  ...over,
});
// a: the user's best job; d: a midwife title whose ad is their best; r: a weak one, still in Yours.
const JOBS = [job("a", 0.9), job("d", 0.555, { role_match: 0.8, role_match_gap: -0.1, fit_z: 2.5 }), job("r", 0.2, { role_match: 0.3 })];
const STATS: Shortlist["stats"] = {
  roles: [
    { title: "registered nurse", best: 0.92 },
    { title: "midwife", best: 0.84 },
  ],
  ads: 900,
  resumeMean: 0.6,
  resumeSd: 0.03,
  likely: 2,
};
// As saved by an earlier run with this profile: a, d and r grade 90, 56 and 20.
const saved = (job_id: string, match_score: number, over: Partial<SavedMatch> = {}): SavedMatch => ({
  job_id,
  match_score,
  applied_at: null,
  ...over,
});

// Database and embedding stand-ins.
function fakes(over: Partial<typeof scoringDeps> = {}) {
  const calls = {
    embeddedProfiles: [] as string[],
    embeddedSummaries: [] as string[][],
    savedHashes: [] as string[],
    shortlistArgs: [] as ShortlistArgs[],
    saved: [] as Record<string, unknown>[][],
    deleted: [] as string[][],
    shortlist: [] as number[],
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
    embedRoleSummaries: async (summaries) => {
      calls.embeddedSummaries.push(summaries);
      return { embedded: 0, errors: [], quotaReached: false };
    },
    loadFormula: async () => SETTING,
    loadShortlist: async (args) => {
      calls.shortlistArgs.push(args);
      return { stats: STATS, jobs: JOBS };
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
    ...over,
  };
  return { deps, calls };
}

const scores = (rows: Record<string, unknown>[]) => Object.fromEntries(rows.map((row) => [row.job_id, row.match_score]));

describe("scoreMatches", () => {
  it("grades every job Yours lists, 100 times its p, saving score and time", async () => {
    const { deps, calls } = fakes();
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, saved: 3, removed: 0, errors: [] });
    assert.deepEqual(calls.shortlist, [3]);
    assert.deepEqual(calls.saved[0]![0], { user_id: "u1", job_id: "a", match_score: 90, scored_at: NOW.toISOString() });
    assert.deepEqual(scores(calls.saved[0]!), { a: 90, d: 56, r: 20 });
  });

  it("asks for the list of the user's normalised roles at their level, with the setting's model and minimum", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => ({ ...PROFILE, level: "mid" }) });
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.shortlistArgs.length, 1);
    const { userId, roles, signals, useProfile, levelAt, formula } = calls.shortlistArgs[0]!;
    assert.deepEqual(
      { userId, roles, useProfile, levelAt },
      {
        userId: "u1",
        roles: ["registered nurse", "midwife"],
        useProfile: true,
        levelAt: 2,
      },
    );
    // Each role's title signals at the user's level, with the credentials their resume shows (AHPRA registration).
    assert.deepEqual(signals, [
      {
        words: ["registered", "nurse"],
        field: "health",
        summary: "Role: registered nurse. Field: health. Level: mid. Must-haves: AHPRA registration.",
      },
      { words: ["midwife"], field: "health", summary: "Role: midwife. Field: health. Level: mid. Must-haves: AHPRA registration." },
    ]);
    assert.deepEqual(calls.embeddedSummaries, [signals.map((role) => role.summary)], "each role summary embedded or looked up");
    assert.deepEqual(
      {
        intercept: formula.intercept,
        weights: formula.weights,
        minYours: formula.minYours,
      },
      { intercept: -20, weights: SETTING.weights, minYours: 3 },
    );
  });

  it("still scores when the role summaries can't be embedded, and reports it", async () => {
    const { deps, calls } = fakes({
      embedRoleSummaries: async () => ({ embedded: 0, errors: ["quota"], quotaReached: true }),
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their role summaries failed: quota"]);
    assert.equal(calls.shortlistArgs.length, 1);
    assert.equal(result.graded, 3);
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

  it("asks for the list without the profile's ad fits when the profile can't be embedded", async () => {
    const { deps, calls } = fakes({
      embedProfile: async () => {
        throw new Error("Gemini is down");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their profile failed: Gemini is down"]);
    assert.equal(calls.shortlistArgs[0]!.useProfile, false);
    assert.deepEqual(scores(calls.saved[0]!), { a: 90, d: 56, r: 20 });
  });

  it("saves only the matches new or graded differently, and deletes those off the list the user didn't apply to", async () => {
    const { deps, calls } = fakes({
      loadUserMatches: async () => [
        saved("a", 90),
        saved("d", 65), // graded differently
        saved("r", 20),
        saved("gone", 50),
        saved("applied", 50, { applied_at: "2026-12-01T00:00:00Z" }),
      ],
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, saved: 1, removed: 1, errors: [] });
    assert.deepEqual(scores(calls.saved[0]!), { d: 56 });
    assert.deepEqual(calls.deleted, [["gone"]]);
  });

  it("saves nothing and deletes nothing when every match already has this run's grade", async () => {
    const { deps, calls } = fakes({
      loadProfile: async () => ({ ...PROFILE, profile_hash: HASH }),
      loadUserMatches: async () => [saved("a", 90), saved("d", 56), saved("r", 20)],
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "nothing new", graded: 3, saved: 0, removed: 0, errors: [] });
    assert.deepEqual(calls.saved, []);
    assert.deepEqual(calls.deleted, []);
    assert.deepEqual(calls.shortlist, [3]);
  });

  it("caps scores by the job's facts against the profile, after p: a level is in p already", async () => {
    const { deps, calls } = fakes({
      loadShortlist: async () => ({
        stats: STATS,
        jobs: [
          job("a", 0.9, { facts: { credentials: ["security_clearance"] } }),
          job("d", 0.9, { facts: { citizenship: "citizen" } }),
          job("c", 0.9, { facts: { seniority: "senior" }, level_gap: 3 }),
        ],
      }),
    });
    await scoreMatches("u1", deps, { now: NOW });
    // a: a clearance they don't show, scaled under the cap of 40 (40 * 90 / 99); d: a citizenship saved before it
    // stopped counting, so no cap even for a permanent resident; c: three levels above entry, which its p weighs.
    assert.deepEqual(scores(calls.saved[0]!), { a: 36, d: 90, c: 90 });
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

  it("follows the match_formula setting's caps", async () => {
    const { deps, calls } = fakes({
      loadFormula: async () => ({ ...SETTING, credentialCap: 60 }),
      loadShortlist: async () => ({ stats: STATS, jobs: [job("a", 0.99, { facts: { credentials: ["security_clearance"] } })] }),
    });
    await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(scores(calls.saved[0]!), { a: 60 });
  });

  it("saves and deletes nothing when the shortlist can't be loaded, and reports the error", async () => {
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
  });

  it("scores nothing without a confirmed profile", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => null });
    assert.equal((await scoreMatches("u1", deps, { now: NOW })).outcome, "nothing to score");
    assert.deepEqual(calls.shortlistArgs, []);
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
  it("counts the jobs listed, in Yours and at a p of 0.5, and names each role's best and the user's ads", () => {
    const applied = job("x", 0.1, { in_yours: false });
    assert.equal(
      describeShortlist({ stats: STATS, jobs: [...JOBS, applied] }),
      '4 listed (3 in Yours, 2 with p >= 0.5, 1 applied to); "registered nurse" best 0.920, "midwife" best 0.840; ' +
        "900 ads, resume similarity mean 0.600 sd 0.030",
    );
    assert.equal(
      describeShortlist({
        stats: { ...STATS, roles: [{ title: "astronaut", best: null }], ads: 0, resumeMean: null, resumeSd: null, likely: 0 },
        jobs: [],
      }),
      '0 listed (0 in Yours, 0 with p >= 0.5, 0 applied to); "astronaut" best none; 0 ads, resume similarity mean none sd none',
    );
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
      embedRoleSummaries: (summaries) =>
        embedRoleSummaries(summaries, {
          ...roleSummaryEmbeddingDeps,
          loadRoleSummaries: async () => new Set(),
          saveRoleSummaries: async () => {},
        }),
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, []);
    assert.equal(result.graded, 3);
    assert.ok(urls.length >= 3, "the profile, the titles and the role summaries are embedded");
    assert.ok(
      urls.every((url) => /:(batchEmbedContents|embedContent)\b/.test(url)),
      urls.join("\n"),
    );
  });
});
