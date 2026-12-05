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
import type { ResumeProfile } from "../../resumes/profile.js";
import { candidateFacts } from "../factChecks.js";
import { DEFAULT_MATCH_FORMULA } from "../matchFormula.js";
import { profileDetails, profileHash, profileText } from "../profileText.js";
import { describe as describeRun, scoreMatches, scoringDeps, scoringRoles } from "../scoreMatches.js";
import type { ScoringArgs, ScoringStats } from "../shortlist.js";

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
const HASH = profileHash(profileText(profileDetails({ ...PROFILE, level: "entry" }, RESUME)));
const SETTING = { intercept: -20, weights: { ...DEFAULT_MATCH_FORMULA.weights, roleMatch: 22 }, minYours: 3 };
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

// Database and embedding stand-ins.
function fakes(over: Partial<typeof scoringDeps> = {}) {
  const calls = {
    embeddedProfiles: [] as string[],
    embeddedTitles: [] as string[][],
    embeddedSummaries: [] as string[][],
    savedHashes: [] as string[],
    scored: [] as ScoringArgs[],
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
    embedTitles: async (titles) => {
      calls.embeddedTitles.push(titles);
      return { embedded: 0, errors: [], quotaReached: false };
    },
    embedRoleSummaries: async (summaries) => {
      calls.embeddedSummaries.push(summaries);
      return { embedded: 0, errors: [], quotaReached: false };
    },
    loadFormula: async () => SETTING,
    scoreAndSave: async (args) => {
      calls.scored.push(args);
      return STATS;
    },
    ...over,
  };
  return { deps, calls };
}

describe("scoreMatches", () => {
  it("scores every job in one run with the user's normalised roles, grade, stage, credentials and the setting's model", async () => {
    const { deps, calls } = fakes();
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result, { outcome: "scored", stats: STATS, errors: [] });
    assert.equal(calls.scored.length, 1);
    const { roles, formula, ...args } = calls.scored[0]!;
    assert.deepEqual(
      roles.map((role) => role.title),
      ["registered nurse", "midwife"],
    );
    assert.equal(args.userId, "u1");
    assert.equal(args.useProfile, true);
    assert.equal(args.grade, 1, "entry with a year of experience: junior");
    assert.equal(args.stage, "graduated");
    assert.equal(args.graduationYear, 2025);
    assert.equal(args.thisYear, 2026);
    assert.ok(!args.missingCredentials.includes("ahpra"), "their resume shows AHPRA registration");
    assert.ok(args.missingCredentials.includes("white_card"));
    assert.deepEqual(
      { intercept: formula.intercept, weights: formula.weights, minYours: formula.minYours, cutoff: formula.cutoff },
      { intercept: -20, weights: SETTING.weights, minYours: 3, cutoff: DEFAULT_MATCH_FORMULA.cutoff },
    );
    // Each role's summary at the user's grade, with the credentials their resume shows, embedded or looked up.
    assert.deepEqual(calls.embeddedSummaries, [
      [
        "Role: registered nurse. Field: health. Level: junior. Must-haves: AHPRA registration, practising certificate.",
        "Role: midwife. Field: health. Level: junior. Must-haves: AHPRA registration, practising certificate.",
      ],
    ]);
    assert.deepEqual(calls.embeddedTitles, [["registered nurse", "midwife"]]);
  });

  it("still scores when the role summaries can't be embedded, and reports it", async () => {
    const { deps, calls } = fakes({ embedRoleSummaries: async () => ({ embedded: 0, errors: ["quota"], quotaReached: true }) });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their role summaries failed: quota"]);
    assert.equal(calls.scored.length, 1);
  });

  it("embeds a changed profile once, as its text without the summary or highlights, and saves its hash", async () => {
    const { deps, calls } = fakes();
    await scoreMatches("u1", deps, { now: NOW });
    assert.equal(calls.embeddedProfiles.length, 1);
    assert.doesNotMatch(calls.embeddedProfiles[0]!, /permanent resident|Cared for patients/);
    assert.deepEqual(calls.savedHashes, [HASH]);

    const unchanged = fakes({ loadProfile: async () => ({ ...PROFILE, profile_hash: HASH }) });
    await scoreMatches("u1", unchanged.deps, { now: NOW });
    assert.deepEqual(unchanged.calls.embeddedProfiles, []);
    assert.equal(unchanged.calls.scored[0]!.useProfile, true);
  });

  it("scores without the profile's ad fits when the profile can't be embedded", async () => {
    const { deps, calls } = fakes({
      embedProfile: async () => {
        throw new Error("Gemini is down");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["embedding their profile failed: Gemini is down"]);
    assert.equal(calls.scored[0]!.useProfile, false);
  });

  it("uses the formula's defaults when the setting can't be loaded", async () => {
    const { deps, calls } = fakes({
      loadFormula: async () => {
        throw new Error("settings unreachable");
      },
    });
    const result = await scoreMatches("u1", deps, { now: NOW });
    assert.deepEqual(result.errors, ["loading the formula failed: settings unreachable"]);
    assert.equal(calls.scored[0]!.formula, DEFAULT_MATCH_FORMULA);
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

  it("scores nothing without a confirmed profile", async () => {
    const { deps, calls } = fakes({ loadProfile: async () => null });
    assert.equal((await scoreMatches("u1", deps, { now: NOW })).outcome, "nothing to score");
    assert.deepEqual(calls.scored, []);
  });
});

describe("scoringRoles", () => {
  const student = candidateFacts({
    level: "entry",
    years_experience: 0,
    summary: "",
    skills: [],
    experience: [],
    education: [{ qualification: "Bachelor of Computer Science", institution: "UNSW", graduation_year: 2028, completed: false }],
    projects: [],
  });

  it("shows a student's intern title on an internship nearest either title, and the plain title on any other job", () => {
    const roles = scoringRoles(["Software Engineer Intern", "Software Engineer", "Data Analyst"], student);
    assert.deepEqual(
      roles.map((role) => [role.title, role.shown]),
      [
        ["software engineer intern", { internship: "Software Engineer Intern", other: "Software Engineer" }],
        ["software engineer", { internship: "Software Engineer Intern", other: "Software Engineer" }],
        ["data analyst", { internship: "Data Analyst", other: "Data Analyst" }],
      ],
    );
  });

  it("drops blanks and repeats, keeping the user's first wording", () => {
    const roles = scoringRoles([" Data  Analyst", "", "data analyst"], student);
    assert.deepEqual(
      roles.map((role) => [role.title, role.shown.other]),
      [["data analyst", "Data Analyst"]],
    );
  });
});

describe("describe", () => {
  it("counts Yours, the jobs at the cutoff, applied, saved and removed, and names each role's best and the user's ads", () => {
    const roles = scoringRoles(["Registered Nurse", "Astronaut"], candidateFacts(profileDetails({ ...PROFILE, level: "entry" }, RESUME)));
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
    assert.ok(urls.length >= 3, "the profile, the titles and the role summaries are embedded");
    assert.ok(
      urls.every((url) => /:(batchEmbedContents|embedContent)\b/.test(url)),
      urls.join("\n"),
    );
  });
});
