import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { embedProfile, embedTitles, titleEmbeddingDeps } from "../../ai/embeddings/embeddings.js";
import { mockFetch } from "../../ai/llm/client/fakeGemini.js";
import { saveRetryPacing } from "../../shared/retrySave.js";
import type { ResumeProfile } from "../../resumes/profile.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { scoreMatches, scoringDeps } from "../scoreMatches.js";
import type { MatchFit } from "../../../../database/queries/matches.js";

process.env.GEMINI_API_KEY ||= "test-key";

const NOW = new Date("2026-12-04T00:00:00.000Z");
const PROFILE = {
  wanted_roles: ["Registered Nurse", "Midwife"],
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

const found = (id: string, similarity: number, graded = false) => ({ id, similarity, graded });
const fit = (job_id: string, over: Partial<MatchFit> = {}): MatchFit => ({
  job_id,
  title_fit: 0.9,
  matched_title: "registered nurse",
  profile_fit: 0.8,
  facts: {},
  ...over,
});

// Database and embedding stand-ins: two titles, each finding a few jobs.
function fakes(over: Partial<typeof scoringDeps> = {}) {
  const calls = {
    embeddedProfiles: [] as string[],
    savedHashes: [] as string[],
    fitsLoaded: [] as string[][],
    saved: [] as Record<string, unknown>[][],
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
    loadTitleCandidates: async (_userId, title) =>
      title === "registered nurse" ? [found("a", 0.95), found("b", 0.9, true), found("c", 0.6)] : [found("d", 0.8)],
    loadStaleMatches: async () => [],
    loadMatchFits: async (_userId, ids) => {
      calls.fitsLoaded.push(ids);
      return ids.map((id) => fit(id));
    },
    loadFormula: async () => null,
    saveShortlistSize: async (_userId, size) => {
      calls.shortlist.push(size);
    },
    saveMatches: async (rows) => {
      calls.saved.push(rows as Record<string, unknown>[]);
      return null;
    },
    loadExistingJobIds: async (ids) => new Set(ids),
    recordScoringOutcome: async (_userId, ok) => {
      calls.outcomes.push(ok);
    },
    ...over,
  };
  return { deps, calls };
}

describe("scoreMatches", () => {
  it("grades the shortlisted jobs new to the user, saving score, title, profile hash and time", async () => {
    const { deps, calls } = fakes();
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", graded: 3, errors: [] });
    assert.deepEqual(calls.fitsLoaded, [["a", "d", "c"]]);
    assert.deepEqual(calls.shortlist, [3]);
    assert.deepEqual(calls.saved[0]![0], {
      user_id: "u1",
      job_id: "a",
      match_score: 89, // 0.6 * 0.9 + 0.4 * 0.8 = 0.86, placed between 0.55 and 0.90
      matched_title: "registered nurse",
      profile_hash: HASH,
      scored_at: NOW.toISOString(),
    });
    assert.deepEqual(calls.outcomes, [true]);
  });

  it("embeds a changed profile once and saves it with its hash", async () => {
    const { deps, calls } = fakes();
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.embeddedProfiles.length, 1);
    assert.doesNotMatch(calls.embeddedProfiles[0]!, /permanent resident|Cared for patients/);
    assert.deepEqual(calls.savedHashes, [HASH]);

    const unchanged = fakes({ loadProfile: async () => ({ ...PROFILE, profile_hash: HASH }) });
    await scoreMatches("u1", unchanged.deps, { now: NOW });
    assert.deepEqual(unchanged.calls.embeddedProfiles, []);
  });

  it("grades again the matches graded with another profile, applied ones included, with the new ones", async () => {
    let askedWith: string | undefined;
    const { deps, calls } = fakes({
      loadStaleMatches: async (_userId, hash) => {
        askedWith = hash;
        return ["b", "old"];
      },
    });
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(askedWith, HASH);
    assert.deepEqual(calls.fitsLoaded, [["a", "d", "c", "b", "old"]]);
    assert.deepEqual(calls.shortlist, [5]);
  });

  it("caps and moves scores by the job's facts against the profile", async () => {
    const { deps, calls } = fakes({
      loadMatchFits: async (_userId, ids) =>
        ids.map((id) =>
          fit(id, {
            facts: id === "a" ? { credentials: ["security_clearance"] } : id === "d" ? { citizenship: "citizen" } : { seniority: "senior" },
          }),
        ),
    });
    await scoreMatches("u1", deps, { now: NOW });
    const scores = Object.fromEntries(calls.saved[0]!.map((row) => [row.job_id, row.match_score]));
    // a: a clearance they don't show, capped at 40; d: a permanent resident where only citizens may apply, capped at
    // 35; c: two levels above entry, 25 down from 89.
    assert.deepEqual(scores, { a: 40, d: 35, c: 64 });
  });

  it("grades on titles alone, saved with no hash, when the profile can't be embedded", async () => {
    let staleLoaded = false;
    const { deps, calls } = fakes({
      embedProfile: async () => {
        throw new Error("Gemini is down");
      },
      loadStaleMatches: async () => {
        staleLoaded = true;
        return [];
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their profile failed: Gemini is down"]);
    assert.equal(staleLoaded, false);
    assert.equal(calls.saved[0]![0]!.match_score, 100); // title fit 0.9 alone
    assert.equal(calls.saved[0]![0]!.profile_hash, null);
    assert.deepEqual(calls.outcomes, [false]);
  });

  it("uses the match_formula setting's weights", async () => {
    const { deps, calls } = fakes({ loadFormula: async () => ({ titleWeight: 0, profileWeight: 1 }) });
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.saved[0]![0]!.match_score, 71); // profile fit 0.8 alone
  });

  it("grades nothing when every shortlisted job is graded", async () => {
    const { deps, calls } = fakes({ loadTitleCandidates: async () => [found("a", 0.9, true)] });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.equal(result.outcome, "nothing new");
    assert.deepEqual(calls.saved, []);
    assert.deepEqual(calls.shortlist, [0]);
    assert.deepEqual(calls.outcomes, [true]);
  });

  it("scores nothing without a confirmed profile, and counts the run as not finished", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => null });
    assert.equal((await scoreMatches("u1", deps, { now: NOW })).outcome, "nothing to score");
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
    assert.deepEqual(result, { outcome: "scored", graded: 2, errors: [] });
    assert.deepEqual(
      calls.saved.at(-1)!.map((row) => row.job_id),
      ["a", "c"],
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
