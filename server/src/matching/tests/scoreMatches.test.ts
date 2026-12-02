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
} from "../scoreMatches.js";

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
      [{ id: "a" }, { id: "b" }],
      [
        { job: 1, score: 80, matches: M(" TypeScript "), checks: C() },
        { job: 0, score: 20, matches: M(), checks: C("Needs 10 years", "") },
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
        { job: 0, score: 70, matches: M(), checks: C() },
        { job: 0, score: 10, matches: M(), checks: C() },
        { job: 5, score: 90, matches: M(), checks: C() },
      ],
      AT,
    );
    assert.deepEqual(rows.map((row) => [row.job_id, row.match_score]), [["a", 70]]);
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
        matches: [{ note: "a", meets_requirement: true }, { note: "b", meets_requirement: false }, { note: "c", meets_requirement: true }],
        checks: [{ note: "d", resume_shows: "yes" }, { note: "e", resume_shows: "partly" }, { note: "f", resume_shows: "no" }],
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
    assert.deepEqual(scores.map((score) => score.job), [0, 3]);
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
    best_rank: 1,
    scoring_key: `key-${id}`,
  });

  // Fake database and Gemini calls; requests counts what would have gone to Gemini.
  function fakes(candidates: Candidate[], overrides: Partial<typeof scoringDeps> = {}) {
    const calls = { requests: 0, candidateLoads: 0, saved: [] as object[], titles: [] as string[], limit: 0, cached: [] as object[] };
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
      loadCachedScores: async () => new Map(),
      saveCachedScores: async (rows) => {
        calls.cached.push(...rows);
        return null;
      },
      generateStructured: (async () => {
        calls.requests++;
        return candidates.map((_, i) => ({ job: i, score: 50, matches: M(MATCH), checks: C(CHECK) }));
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

  it("loads up to 1,000 candidates at once, for every role, mapped to a standard title or not", async () => {
    const { deps, calls } = fakes([job("a")], {
      loadProfile: async () => ({ ...PROFILE, wanted_roles: ["Engineer", " Graduate Nurse "] }),
      mapRoles: async () => new Map([["engineer", ["standard-id"]]]),
    });
    assert.equal((await scoreMatches("user", deps)).outcome, "scored");
    assert.equal(calls.candidateLoads, 1);
    assert.equal(calls.limit, 1_000);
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
      return titles.map((m) => ({ job: Number(m[1]), score: 50, matches: M(MATCH), checks: C(CHECK) }));
    }) as unknown as (typeof scoringDeps)["generateStructured"];
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...job(`j${i}`), title: `t${i}`, scoring_key: `key-${String(i).padStart(4, "0")}` }));

  it("scores 250 candidates in 4 requests of up to 63, in scoring key order, saving each batch", async () => {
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

    it("counts a scoring key's postings as one of the 250 places, keeping all of them", async () => {
      const sent: string[][] = [];
      const shared = copies("key-0000", ["a", "b", "c", "d", "e"]);
      const { deps, calls } = fakes([...shared, ...many(300).slice(1)], { generateStructured: batchAnswers(sent) });
      await scoreMatches("user", deps);
      assert.equal(sent.flat().length, 250);
      assert.equal(calls.saved.length, 254);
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

  describe("the scoring cache", () => {
    // A cache kept in memory between runs, as the database would keep it.
    function memoryCache() {
      const rows = new Map<string, { scoring_key: string; score: number; matches: string[]; checks: string[] }>();
      const id = (r: { profile_hash: string; scoring_key: string; prompt_version: number }) =>
        `${r.profile_hash}|${r.scoring_key}|${r.prompt_version}`;
      return {
        rows,
        deps: {
          loadCachedScores: async (_user: string, hash: string, version: number, keys: string[]) =>
            new Map(keys.flatMap((key) => {
              const row = rows.get(id({ profile_hash: hash, scoring_key: key, prompt_version: version }));
              return row ? [[key, row] as const] : [];
            })),
          saveCachedScores: async (saved: { profile_hash: string; scoring_key: string; prompt_version: number; score: number; matches: string[]; checks: string[] }[]) => {
            for (const row of saved) rows.set(id(row), row);
            return null;
          },
        } as Partial<typeof scoringDeps>,
      };
    }
    // Jobs whose ads each name their own service.
    const services = (count: number) =>
      many(count).map((job, i) => ({ ...job, raw_data: { description: `Build our ledger${String(i).padStart(3, "0")} service in TypeScript` } }));
    // Answers like Gemini would, the same every time, counting the requests.
    let requests = 0;
    const answers = (async (_schema: unknown, _instruction: string, request: string) => {
      requests++;
      return [...request.matchAll(/^Job (\d+): (\S+) at/gm)].map((m) => ({
        job: Number(m[1]),
        score: 40 + (Number(m[2]!.slice(1)) % 50),
        matches: M(`Their ledger${m[2]!.slice(1).padStart(3, "0")} service needs your TypeScript work`),
        checks: C("They want 3 years of Go, and you have 1"),
      }));
    }) as unknown as (typeof scoringDeps)["generateStructured"];

    it("saves one cache row per scoring key, with the notes that were saved", async () => {
      requests = 0;
      const cache = memoryCache();
      const { deps } = fakes(services(3), { ...cache.deps, generateStructured: answers });
      await scoreMatches("user", deps);
      assert.deepEqual([...cache.rows.values()].map((r) => [r.scoring_key, r.score, r.matches]), [
        ["key-0000", 40, ["Their ledger000 service needs your TypeScript work"]],
        ["key-0001", 41, ["Their ledger001 service needs your TypeScript work"]],
        ["key-0002", 42, ["Their ledger002 service needs your TypeScript work"]],
      ]);
    });

    it("scores the same jobs again from the cache alone, with identical rows", async () => {
      requests = 0;
      const cache = memoryCache();
      const first = fakes(services(70), { ...cache.deps, generateStructured: answers });
      await scoreMatches("user", first.deps);
      assert.equal(requests, 2);
      requests = 0;
      const second = fakes(services(70), { ...cache.deps, generateStructured: answers });
      assert.deepEqual(await scoreMatches("user", second.deps), { outcome: "scored", errors: [] });
      assert.equal(requests, 0);
      const rows = (calls: { saved: object[] }) =>
        (calls.saved as { job_id: string; match_score: number; gemini_reasons: string[]; gemini_checks: string[] }[])
          .map(({ job_id, match_score, gemini_reasons, gemini_checks }) => ({ job_id, match_score, gemini_reasons, gemini_checks }))
          .sort((a, b) => (a.job_id < b.job_id ? -1 : 1));
      assert.deepEqual(rows(second.calls), rows(first.calls));
    });

    it("scores again when the profile changes, since the cache is keyed by its hash", async () => {
      const cache = memoryCache();
      await scoreMatches("user", fakes(services(2), { ...cache.deps, generateStructured: answers }).deps);
      requests = 0;
      const changed = fakes(services(2), {
        ...cache.deps,
        generateStructured: answers,
        loadLatestResumeProfile: async () => ({ ...RESUME, skills: ["TypeScript", "Go"] }),
      });
      await scoreMatches("user", changed.deps);
      assert.equal(requests, 1);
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
    const advertised = (id: string) => ({ ...job(id), raw_data: { description: "Our 2027 graduate intake builds in Go, Next.js and React, with Streamlit dashboards" } });

    it("sends no rewrite request when every note is fine, and strips labels", async () => {
      const { deps, calls } = fakes([advertised("a")], {
        generateStructured: scored(["Eligibility: You finish at UNSW in 2027, inside their intake"], ["They want 3 years of Go, and you have 1 (eligibility)"]),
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
          return [{ job: 0, score: 70, matches: M("Your React work aligned with their stack", "You built UniEats in Next.js"), checks: C("Check if you have Streamlit experience") }];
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
          return [{ job: 0, score: 70, matches: M("You built UniEats in Next.js", "You'd relocate to Sydney"), checks: C("They want Go, and you have TypeScript", "Travel to Perth is required") }];
        return [{ note: 0, text: "Moving to Sydney works" }, { note: 1, text: "" }];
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
          return [{ job: 0, score: 70, matches: M("UniEats is in React, the stack their team uses, and you're based in Sydney"), checks: C("They need Go for their API, and the job needs you to relocate") }];
        return [{ note: 0, text: "" }, { note: 1, text: "Relocating is needed" }];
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
          return [{ job: 0, score: 76, matches: M(MATCH), checks: [{ note: met, resume_shows: "yes" }, { note: CHECK, resume_shows: "no" }] }];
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

    it("holds a check that says in its own words they meet it, whatever its label", async () => {
      const generateStructured = (async (_schema: unknown, instruction: string) => {
        if (instruction.startsWith("You fix notes")) return [{ note: 0, text: "They require a QLD electrical licence, which you have" }];
        return [{ job: 0, score: 76, matches: M(MATCH), checks: C("They require a QLD electrical licence, which you have", CHECK) }];
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps, calls } = fakes([advertised("a")], { generateStructured });
      await scoreMatches("user", deps);
      for (const row of calls.saved as { gemini_checks: string[] }[]) assert.deepEqual(row.gemini_checks, [CHECK]);
    });

    it("costs at most five requests for a full run that needs a rewrite", async () => {
      let requests = 0;
      const generateStructured = (async (_schema: unknown, instruction: string, request: string) => {
        requests++;
        if (instruction.startsWith("You fix notes")) return [];
        const count = [...request.matchAll(/^Job (\d+):/gm)].length;
        return Array.from({ length: count }, (_, i) => ({ job: i, score: 50, matches: M("Your skills align with theirs"), checks: C("They want Go") }));
      }) as unknown as (typeof scoringDeps)["generateStructured"];
      const { deps } = fakes(many(300), { generateStructured });
      await scoreMatches("user", deps);
      assert.equal(requests, 5);
    });
  });
});
