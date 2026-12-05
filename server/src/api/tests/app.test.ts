import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listMatches, type LoadMatchRows } from "../../matching/listMatches.js";
import type { ResumeStatus } from "../../resumes/resumes.js";
import { uploadResume } from "../../resumes/uploadResume.js";
import { isOnDemand } from "../../ai/llm/client/gate.js";
import { createApp, readApiPort, readCorsOrigins, readProxyHops } from "../app.js";
import type { ApiDeps, PublicDeps } from "../types.js";
import { addressReader } from "../clientAddress.js";

const TOKENS: Record<string, string> = { "alice-token": "alice", "bob-token": "bob" };
const RESUMES: Record<string, ResumeStatus> = {
  alice: { resumeId: "r-alice", status: "ready", error: null, profile: null, fileName: "Alice Resume.pdf" },
  bob: { resumeId: "r-bob", status: "failed", error: "No text was found", profile: null, fileName: null },
};

function app(overrides: Partial<ApiDeps & PublicDeps> = {}, options: Parameters<typeof createApp>[1] = {}) {
  return createApp(
    {
      userIdFromToken: async (token) => TOKENS[token] ?? null,
      recordActivity: () => {},
      loadResumeStatus: async (userId) => RESUMES[userId] ?? null,
      uploadResume: async () => ({ ok: true, resumeId: "r-new", status: "parsing" }),
      confirmProfile: async () => ({ ok: true, unmappedRoles: [], errors: [] }),
      listMatches: async () => ({ ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }),
      listOtherJobs: async () => ({ ok: true, jobs: [], nextCursor: null, total: null }),
      setApplied: async () => undefined,
      topUpYours: async () => {},
      feedback: { seen: async () => 0, outcome: async () => {} },
      loadProfile: async () => ({ profile: null, matches: 0, scoring: false, shortlist: 0 }),
      scoring: {
        runs: { current: () => null, subscribe: () => () => {} },
        isScoring: async () => false,
        lastRunFailed: async () => false,
        matchCards: async () => [],
        countMatchViews: async () => ({ yours: 0, more: 0, applied: 0 }),
      },
      listFeed: async () => ({ ok: true, jobs: [], nextCursor: null, total: 0 }),
      loadStats: async () => ({ jobs: 3, employers: 2 }),
      clientAddress: addressReader(2),
      ...overrides,
    },
    options,
  );
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe("API auth", () => {
  for (const [method, path] of [
    ["GET", "/api/v1/resume"],
    ["POST", "/api/v1/resume"],
    ["POST", "/api/v1/profile/confirm"],
    ["GET", "/api/v1/matches"],
  ] as const) {
    it(`rejects ${method} ${path} without a token`, async () => {
      const res = await app().request(path, { method });
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: "Sign in to continue." });
    });

    it(`rejects ${method} ${path} with an invalid token`, async () => {
      const res = await app().request(path, { method, headers: auth("forged") });
      assert.equal(res.status, 401);
    });
  }

  it("records the signed-in user as active, and nobody for a rejected request", async () => {
    const active: string[] = [];
    const recordActivity = (userId: string) => void active.push(userId);
    await app({ recordActivity }).request("/api/v1/resume", { headers: auth("forged") });
    await app({ recordActivity }).request("/api/v1/resume");
    assert.deepEqual(active, []);
    const res = await app({ recordActivity }).request("/api/v1/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(active, ["alice"]);
  });

  it("serves nothing outside /api/v1", async () => {
    const res = await app().request("/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "Not found." });
  });
});

describe("GET /api/v1/resume", () => {
  it("returns the signed-in user's resume", async () => {
    const res = await app().request("/api/v1/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { resumeId: "r-alice", status: "ready", profile: null, fileName: "Alice Resume.pdf" });
  });

  it("can't read another user's resume", async () => {
    // Alice names Bob every way a client could; only her token decides whose resume is read.
    const asked: string[] = [];
    const res = await app({
      loadResumeStatus: async (userId) => {
        asked.push(userId);
        return RESUMES[userId] ?? null;
      },
    }).request("/api/v1/resume?userId=bob&user_id=bob", {
      headers: { ...auth("alice-token"), "x-user-id": "bob" },
    });
    assert.deepEqual(asked, ["alice"]);
    assert.equal(((await res.json()) as { resumeId: string }).resumeId, "r-alice");
  });

  it("includes parseError only when parsing failed", async () => {
    const res = await app().request("/api/v1/resume", { headers: auth("bob-token") });
    assert.deepEqual(await res.json(), { resumeId: "r-bob", status: "failed", parseError: "No text was found", fileName: null });
  });

  it("returns 404 when the user has no resume", async () => {
    const res = await app({ loadResumeStatus: async () => null }).request("/api/v1/resume", {
      headers: auth("alice-token"),
    });
    assert.equal(res.status, 404);
  });

  it("hides internal errors", async () => {
    const res = await app({
      loadResumeStatus: async () => {
        throw new Error("connection string postgres://secret");
      },
    }).request("/api/v1/resume", { headers: auth("alice-token") });
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /secret|at /);
  });
});

describe("POST /api/v1/resume", () => {
  // The real uploadResume: an unusable file is rejected before it touches storage, the database or pg-boss.
  const realUpload: Partial<ApiDeps> = {
    uploadResume: (userId, bytes) => uploadResume(undefined as never, userId, bytes),
  };
  const upload = (deps: Partial<ApiDeps>, bytes: Uint8Array | string, name = "resume.pdf") => {
    const form = new FormData();
    form.set("file", new File([bytes as BlobPart], name));
    return app(deps).request("/api/v1/resume", { method: "POST", headers: auth("alice-token"), body: form });
  };

  it("rejects a file that isn't a PDF or .docx, whatever its name says", async () => {
    const res = await upload(realUpload, "just some text", "resume.pdf");
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "Please upload a PDF or Word (.docx) file." });
  });

  it("rejects an oversized file", async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(new TextEncoder().encode("%PDF-1.7"));
    const res = await upload(realUpload, big);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The file is larger than 10 MB." });
  });

  it("rejects a body far over the limit before reading it all", async () => {
    let called = false;
    const res = await upload(
      {
        uploadResume: async () => {
          called = true;
          return { ok: true, resumeId: "r", status: "parsing" };
        },
      },
      new Uint8Array(11 * 1024 * 1024),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The file is larger than 10 MB." });
    assert.equal(called, false);
  });

  it("rejects a request without a file", async () => {
    const res = await app().request("/api/v1/resume", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /"file" field/);
  });

  it("uploads for the token's user and returns the resume's status", async () => {
    const calls: [string, number][] = [];
    const res = await upload(
      {
        uploadResume: async (userId, bytes) => {
          calls.push([userId, bytes.byteLength]);
          return { ok: true, resumeId: "r-1", status: "ready" };
        },
      },
      "%PDF-1.7 resume",
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { resumeId: "r-1", status: "ready" });
    assert.deepEqual(calls, [["alice", 15]]);
  });
});

describe("POST /api/v1/profile/confirm", () => {
  it("returns 400 with the validation message for invalid input", async () => {
    const { confirmProfile } = await import("../../resumes/confirmProfile.js");
    const res = await app({
      // The real validation runs first and returns before touching the database.
      confirmProfile: (userId, body) => confirmProfile(undefined as never, userId, body),
    }).request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: ["Nurse"], level: "boss" }),
    });
    assert.equal(res.status, 400);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /level must be one of/);
  });

  it("returns 400 for a body that isn't JSON", async () => {
    const res = await app().request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{not json",
    });
    assert.equal(res.status, 400);
  });

  it("confirms for the token's user and returns the result", async () => {
    const calls: [string, unknown][] = [];
    const body = { wanted_roles: ["Nurse"], level: "mid", userId: "bob" };
    const res = await app({
      confirmProfile: async (userId, input) => {
        calls.push([userId, input]);
        return { ok: true, unmappedRoles: ["Nurse"], errors: [] };
      },
    }).request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, unmappedRoles: ["Nurse"], errors: [] });
    assert.equal(calls[0]![0], "alice");
  });

  it("rejects an oversized body", async () => {
    const res = await app().request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ wanted_roles: ["x".repeat(70_000)] }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "The request body is too large." });
  });

  it("doesn't pass on internal error details", async () => {
    const res = await app({
      confirmProfile: async () => ({
        ok: true,
        unmappedRoles: ["Nurse"],
        errors: ['Gemini batch 1: Gemini returned HTTP 503: {"error":"internal"}', "saving Gemini titles failed: relation x"],
      }),
    }).request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{}",
    });
    const body = (await res.json()) as { errors: string[] };
    assert.equal(body.errors.length, 1);
    assert.doesNotMatch(body.errors[0]!, /Gemini|HTTP|relation/);
  });
});

describe("GET /api/v1/matches", () => {
  // Both users' matches in one table, as in job_matches; the fakes filter by user as list_matches and setApplied do.
  const row = (user: string, job: string, score: number, appliedAt: string | null = null) => ({
    user,
    job_id: `00000000-0000-4000-8000-00000000000${job}`,
    title: `${user} job ${job}`,
    company: "Acme",
    city: "Sydney",
    state: "New South Wales",
    more_places: 0,
    apply_url: null,
    last_updated: "2026-11-29T00:00:00+00:00",
    match_score: score,
    matched_title: job === "1" ? "Software Engineer Intern" : null,
    scored_at: "2026-11-30T00:00:00+00:00",
    applied_at: appliedAt,
    work_mode: "hybrid",
    employment_type: "graduate",
    posted_at: "2026-11-28T00:00:00+00:00",
    is_fresh: job === "1",
    pay: job === "1" ? { min: 40, max: 40, unit: "hour" } : null,
    logo: null,
  });
  const fresh = () => [
    row("alice", "1", 90),
    row("bob", "2", 99),
    row("alice", "3", 80),
    row("bob", "4", 70),
    row("alice", "5", 60),
    row("alice", "6", 95, "2026-12-01T00:00:00+00:00"),
    row("alice", "7", 50, "2026-12-02T00:00:00+00:00"),
  ];
  let table = fresh();
  const asked: string[] = [];
  const load: LoadMatchRows = async ({ userId, view, limit, after }) => {
    asked.push(userId);
    const mine = table.filter((r) => r.user === userId && (view === "applied") === (r.applied_at !== null));
    if (view === "applied")
      return mine
        .filter((r) => !after || ("appliedAt" in after && r.applied_at! < after.appliedAt))
        .sort((x, y) => y.applied_at!.localeCompare(x.applied_at!))
        .slice(0, limit);
    return mine
      .filter((r) => !after || ("score" in after && r.match_score < after.score))
      .sort((x, y) => y.match_score - x.match_score)
      .slice(0, limit);
  };
  const counts = async (userId: string) => ({
    yours: table.filter((r) => r.user === userId && r.applied_at === null).length,
    more: 0, // the feed's jobs not graded for the user, which this table doesn't hold
    applied: table.filter((r) => r.user === userId && r.applied_at !== null).length,
  });
  const setApplied = async (userId: string, jobId: string, applied: boolean) => {
    const match = table.find((r) => r.user === userId && r.job_id === jobId);
    if (!match) return undefined;
    match.applied_at = applied ? "2026-12-04T00:00:00+00:00" : null;
    return match.applied_at;
  };
  const matchesApp = () =>
    app({
      listMatches: (userId, query, filterQuery) => listMatches(userId, query, load, filterQuery, counts, async () => new Set()),
      setApplied,
    });
  type Page = {
    matches: { title: string; appliedAt: string | null }[];
    nextCursor: string | null;
    counts: { yours: number; more: number; applied: number };
  };
  const get = async (path: string, token = "alice-token") =>
    (await (await matchesApp().request(path, { headers: auth(token) })).json()) as Page;

  it("never returns another user's matches, however the request names them", async () => {
    table = fresh();
    asked.length = 0;
    const res = await matchesApp().request("/api/v1/matches?userId=bob&user_id=bob", {
      headers: { ...auth("alice-token"), "x-user-id": "bob" },
    });
    assert.equal(res.status, 200);
    const page = (await res.json()) as Page;
    assert.deepEqual(
      page.matches.map((m) => m.title),
      ["alice job 1", "alice job 3", "alice job 5"],
    );
    assert.deepEqual(asked, ["alice"]);
  });

  it("lists open matches by default, best score first, with both views' counts", async () => {
    table = fresh();
    const page = await get("/api/v1/matches");
    assert.deepEqual(
      page.matches.map((m) => [m.title, m.appliedAt]),
      [
        ["alice job 1", null],
        ["alice job 3", null],
        ["alice job 5", null],
      ],
    );
    assert.deepEqual(page.counts, { yours: 3, more: 0, applied: 2 });
    assert.deepEqual((await get("/api/v1/matches?view=open")).matches.length, 3);
  });

  it("lists every graded match in Yours whatever its score, and no longer serves More roles as matches", async () => {
    table = [...fresh(), row("alice", "8", 59), row("alice", "9", 30)];
    const yours = await get("/api/v1/matches?view=yours");
    assert.deepEqual(
      yours.matches.map((m) => m.title),
      ["alice job 1", "alice job 3", "alice job 5", "alice job 8", "alice job 9"],
    );
    assert.deepEqual(yours.counts, { yours: 5, more: 0, applied: 2 });
    for (const view of ["more", "best"])
      assert.equal((await matchesApp().request(`/api/v1/matches?view=${view}`, { headers: auth("alice-token") })).status, 400);
  });

  it("lists applied matches most recently applied first, and pages them", async () => {
    table = fresh();
    const first = await get("/api/v1/matches?view=applied&limit=1");
    assert.deepEqual(
      first.matches.map((m) => [m.title, m.appliedAt]),
      [["alice job 7", "2026-12-02T00:00:00+00:00"]],
    );
    assert.deepEqual(first.counts, { yours: 3, more: 0, applied: 2 });
    const second = await get(`/api/v1/matches?view=applied&limit=1&cursor=${first.nextCursor}`);
    assert.deepEqual(
      second.matches.map((m) => m.title),
      ["alice job 6"],
    );
    assert.equal(second.nextCursor, null);
  });

  it("pages with the cursor, still only the user's own", async () => {
    table = fresh();
    const first = await get("/api/v1/matches?limit=2");
    assert.deepEqual(
      first.matches.map((m) => m.title),
      ["alice job 1", "alice job 3"],
    );
    assert.ok(first.nextCursor);
    const second = await get(`/api/v1/matches?limit=2&cursor=${first.nextCursor}`);
    assert.deepEqual(
      second.matches.map((m) => m.title),
      ["alice job 5"],
    );
    assert.equal(second.nextCursor, null);
  });

  it("marks a match applied, moving it to the applied view, and moves it back on undo", async () => {
    table = fresh();
    const job = "00000000-0000-4000-8000-000000000003";
    const res = await matchesApp().request(`/api/v1/matches/${job}/applied`, { method: "POST", headers: auth("alice-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { jobId: job, appliedAt: "2026-12-04T00:00:00+00:00" });
    let open = await get("/api/v1/matches");
    assert.deepEqual(
      open.matches.map((m) => m.title),
      ["alice job 1", "alice job 5"],
    );
    assert.deepEqual(open.counts, { yours: 2, more: 0, applied: 3 });
    assert.equal((await get("/api/v1/matches?view=applied")).matches[0]!.title, "alice job 3");

    const undo = await matchesApp().request(`/api/v1/matches/${job}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.equal(undo.status, 200);
    assert.deepEqual(await undo.json(), { jobId: job, appliedAt: null });
    open = await get("/api/v1/matches");
    assert.deepEqual(open.counts, { yours: 3, more: 0, applied: 2 });
  });

  it("won't let another user mark or unmark your match", async () => {
    table = fresh();
    const alices = "00000000-0000-4000-8000-000000000001";
    for (const method of ["POST", "DELETE"]) {
      const res = await matchesApp().request(`/api/v1/matches/${alices}/applied`, { method, headers: auth("bob-token") });
      assert.equal(res.status, 404);
    }
    assert.equal(table.find((r) => r.job_id === alices)!.applied_at, null);
    const applied = "00000000-0000-4000-8000-000000000006";
    await matchesApp().request(`/api/v1/matches/${applied}/applied`, { method: "DELETE", headers: auth("bob-token") });
    assert.notEqual(table.find((r) => r.job_id === applied)!.applied_at, null);
  });

  it("needs a signed-in user and a job id to mark a match", async () => {
    const job = "00000000-0000-4000-8000-000000000001";
    assert.equal((await matchesApp().request(`/api/v1/matches/${job}/applied`, { method: "POST" })).status, 401);
    const bad = await matchesApp().request("/api/v1/matches/not-a-job/applied", { method: "POST", headers: auth("alice-token") });
    assert.equal(bad.status, 400);
  });

  it("returns camelCase fields", async () => {
    table = fresh();
    const page = (await (await matchesApp().request("/api/v1/matches?limit=1", { headers: auth("bob-token") })).json()) as {
      matches: Record<string, unknown>[];
    };
    assert.deepEqual(Object.keys(page.matches[0]!).sort(), [
      "appliedAt",
      "applyUrl",
      "city",
      "company",
      "employmentType",
      "isFresh",
      "jobId",
      "listing",
      "location",
      "logoUrl",
      "matchScore",
      "matchedTitle",
      "pay",
      "postedAt",
      "state",
      "title",
      "workMode",
    ]);
  });

  it("names the user's role each match came from, and never the requirements it caps on", async () => {
    table = fresh();
    const page = (await (await matchesApp().request("/api/v1/matches", { headers: auth("alice-token") })).json()) as {
      matches: Record<string, unknown>[];
    };
    assert.deepEqual(
      page.matches.map((m) => m.matchedTitle),
      ["Software Engineer Intern", null, null],
    );
    assert.ok(page.matches.every((m) => !("blockers" in m)));
  });

  it("gives each match one location to show, null when the job has none", async () => {
    const placed = { ...row("carol", "1", 90), city: "Cairns", state: "Queensland" };
    const unplaced = { ...row("carol", "2", 80), city: null, state: null };
    const blank = { ...row("carol", "3", 70), city: " ", state: "" };
    const res = await app({
      listMatches: (userId, query) =>
        listMatches(
          userId,
          query,
          async () => [placed, unplaced, blank],
          {},
          counts,
          async () => new Set(),
        ),
    }).request("/api/v1/matches", { headers: auth("alice-token") });
    const page = (await res.json()) as { matches: { location: string | null; city: string | null; state: string | null }[] };
    assert.deepEqual(
      page.matches.map((m) => [m.location, m.city, m.state]),
      [
        ["Cairns QLD", "Cairns", "Queensland"],
        [null, null, null],
        [null, null, null],
      ],
    );
  });

  const cursor = (value: unknown) => `cursor=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
  const job = "00000000-0000-4000-8000-000000000001";
  for (const query of [
    "limit=0",
    "limit=101",
    "limit=ten",
    "cursor=nope",
    "view=all",
    // Forged cursors Postgres would reject: a score past smallint, and dates V8 reads but Postgres doesn't.
    cursor([999999, "2026-11-30T00:00:00+00:00", job]),
    cursor([50, "1", job]),
    cursor([50, "Tue Dec 01 2026", job]),
    cursor([50, "0000-01-01T00:00:00Z", job]),
    cursor([50, "2026-01-01T00:00:00+23:59", job]),
    cursor([50, "2026-01-01T00:00:00+16:00", job]),
    // A cursor from the other view.
    cursor(["applied", "2026-11-30T00:00:00+00:00", job]),
    `view=applied&${cursor([50, "2026-11-30T00:00:00+00:00", job])}`,
  ]) {
    it(`returns 400 for ${query}`, async () => {
      const res = await matchesApp().request(`/api/v1/matches?${query}`, { headers: auth("alice-token") });
      assert.equal(res.status, 400);
      assert.ok(((await res.json()) as { error: string }).error);
    });
  }
});

describe("readApiPort", () => {
  it("uses the default when API_PORT is unset or blank", () => {
    assert.equal(readApiPort(undefined), 3001);
    assert.equal(readApiPort(""), 3001);
    assert.equal(readApiPort("  "), 3001);
  });

  it("reads a port and rejects anything else", () => {
    assert.equal(readApiPort("8080"), 8080);
    for (const raw of ["0", "abc", "70000", "80.5"]) assert.throws(() => readApiPort(raw), /API_PORT/);
  });
});

describe("on-demand Gemini", () => {
  it("runs every API request's work on demand", async () => {
    const seen: boolean[] = [];
    const deps: Partial<ApiDeps> = {
      loadResumeStatus: async () => (seen.push(isOnDemand()), null),
      listMatches: async () => (
        seen.push(isOnDemand()),
        { ok: true, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } }
      ),
      confirmProfile: async () => (seen.push(isOnDemand()), { ok: true, unmappedRoles: [], errors: [] }),
    };
    const a = app(deps);
    await a.request("/api/v1/resume", { headers: auth("alice-token") });
    await a.request("/api/v1/matches", { headers: auth("alice-token") });
    await a.request("/api/v1/profile/confirm", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: "{}",
    });
    assert.deepEqual(seen, [true, true, true]);
    assert.equal(isOnDemand(), false);
  });
});

describe("public routes", () => {
  it("serve the job list and stats without a token, while signed-in routes still need one", async () => {
    const api = app();
    assert.equal((await api.request("/api/v1/jobs")).status, 200);
    assert.equal((await api.request("/api/v1/stats")).status, 200);
    assert.equal((await api.request("/api/v1/profile")).status, 401);
    assert.equal((await api.request("/api/v1/matches")).status, 401);
  });

  it("passes the query to the job list and returns its page", async () => {
    let seen: Record<string, string[] | undefined> = {};
    const listFeed = async (query: Record<string, string[] | undefined>) => {
      seen = { ...query };
      return { ok: true as const, jobs: [], nextCursor: "next", total: 9 };
    };
    const res = await app({ listFeed }).request("/api/v1/jobs?q=react&limit=5");
    assert.deepEqual(await res.json(), { jobs: [], nextCursor: "next", total: 9 });
    assert.deepEqual(seen, { q: ["react"], limit: ["5"] });
  });

  it("lets browsers keep the first page of the job list for a minute, and no other page", async () => {
    const api = app();
    assert.equal((await api.request("/api/v1/jobs")).headers.get("cache-control"), "public, max-age=60, stale-while-revalidate=600");
    assert.equal(
      (await api.request("/api/v1/jobs?limit=30")).headers.get("cache-control"),
      "public, max-age=60, stale-while-revalidate=600",
    );
    assert.equal((await api.request("/api/v1/jobs?q=nurse")).headers.get("cache-control"), null);
    assert.equal((await api.request("/api/v1/jobs?cursor=abc")).headers.get("cache-control"), null);
  });

  it("gzips a large answer for a browser that takes gzip", async () => {
    const jobs = Array.from({ length: 30 }, (_, i) => ({ jobId: String(i), title: "Graduate Software Engineer" }));
    const api = app({ listFeed: async () => ({ ok: true, jobs, nextCursor: null, total: 30 }) as never });
    const zipped = await api.request("/api/v1/jobs", { headers: { "accept-encoding": "gzip" } });
    assert.equal(zipped.headers.get("content-encoding"), "gzip");
    assert.match(zipped.headers.get("vary") ?? "", /accept-encoding/i);
    const text = await new Response(zipped.body!.pipeThrough(new DecompressionStream("gzip"))).text();
    assert.equal(JSON.parse(text).jobs.length, 30);
    assert.equal((await api.request("/api/v1/jobs")).headers.get("content-encoding"), null);
  });

  it("answers a bad job list query with 400", async () => {
    const res = await app({ listFeed: async () => ({ ok: false, reason: "limit must be at most 100." }) }).request(
      "/api/v1/jobs?limit=101",
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "limit must be at most 100." });
  });

  it("limits job list requests per address, so one address can't use up another's", async () => {
    const api = app();
    const list = (address: string) => api.request("/api/v1/jobs", { headers: { "x-forwarded-for": `${address}, 10.0.0.1` } });
    for (let i = 0; i < 120; i++) assert.equal((await list("1.1.1.1")).status, 200);
    const limited = await list("1.1.1.1");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal((await list("2.2.2.2")).status, 200);
  });
});

describe("GET /profile", () => {
  it("returns the signed-in user's saved profile, match count and shortlist size", async () => {
    const seen: string[] = [];
    const loadProfile = async (userId: string) => {
      seen.push(userId);
      return {
        profile: { wanted_roles: ["Electrician"], level: "mid" as const },
        matches: 4,
        scoring: true,
        shortlist: 250,
      };
    };
    const res = await app({ loadProfile }).request("/api/v1/profile", { headers: auth("bob-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      profile: { wanted_roles: ["Electrician"], level: "mid" },
      matches: 4,
      scoring: true,
      shortlist: 250,
    });
    assert.deepEqual(seen, ["bob"]);
  });
});

describe("GET /matches filters", () => {
  it("passes the filters in the query on with the user's id", async () => {
    let seen: unknown[] = [];
    const listMatches = async (userId: string, query: unknown, filterQuery: Record<string, string[] | undefined>) => {
      seen = [userId, { ...(query as object) }, { ...filterQuery }];
      return { ok: true as const, matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } };
    };
    await app({ listMatches }).request("/api/v1/matches?limit=5&q=react", { headers: auth("alice-token") });
    assert.deepEqual(seen, ["alice", { limit: "5", q: "react" }, { limit: ["5"], q: ["react"] }]);
  });
});

describe("client address", () => {
  const seen = async (hops: number, forwarded?: string) => {
    const api = createApp({
      ...({} as ApiDeps & PublicDeps),
      loadStats: async () => ({ jobs: 0, employers: 0 }),
      clientAddress: addressReader(hops),
    });
    let address = "";
    api.use("/probe", async (c) => {
      address = addressReader(hops)(c);
      return c.text("ok");
    });
    await api.request("/probe", { headers: forwarded ? { "x-forwarded-for": forwarded } : {} });
    return address;
  };

  it("ignores X-Forwarded-For with no trusted proxy, so a client can't pick its own address", async () => {
    assert.equal(await seen(0, "6.6.6.6"), "unknown");
  });

  it("takes the address the outermost trusted proxy saw, not one the client added in front", async () => {
    assert.equal(await seen(1, "6.6.6.6, 1.2.3.4"), "1.2.3.4");
    assert.equal(await seen(2, "6.6.6.6, 1.2.3.4, 10.0.0.1"), "1.2.3.4");
  });

  it("falls back to the connection when the header is shorter than the proxy chain", async () => {
    assert.equal(await seen(2, "1.2.3.4"), "unknown");
  });

  it("reads TRUSTED_PROXY_HOPS", () => {
    assert.equal(readProxyHops(undefined), 0);
    assert.equal(readProxyHops("1"), 1);
    assert.throws(() => readProxyHops("-1"), /TRUSTED_PROXY_HOPS/);
    assert.throws(() => readProxyHops("one"), /TRUSTED_PROXY_HOPS/);
  });
});

describe("hardening", () => {
  it("sends security headers on every response", async () => {
    for (const path of ["/api/v1/jobs", "/api/v1/profile", "/nowhere"]) {
      const res = await app().request(path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
      assert.ok(res.headers.get("strict-transport-security"));
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    }
  });

  it("allows only the configured origins to call it from another origin", async () => {
    const api = app({}, { corsOrigins: ["https://applyahead.example"] });
    const preflight = (origin: string) =>
      api.request("/api/v1/matches", {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
      });
    const allowed = await preflight("https://applyahead.example");
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://applyahead.example");
    assert.match(allowed.headers.get("access-control-allow-headers") ?? "", /Authorization/i);
    assert.equal((await preflight("https://evil.example")).headers.get("access-control-allow-origin"), null);
    const list = await api.request("/api/v1/jobs", { headers: { origin: "https://applyahead.example" } });
    assert.equal(list.headers.get("access-control-allow-origin"), "https://applyahead.example");
  });

  it("sends no CORS headers when no origins are configured", async () => {
    const res = await app().request("/api/v1/jobs", { headers: { origin: "https://applyahead.example" } });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });

  it("reads CORS_ORIGINS and rejects anything that isn't an origin", () => {
    assert.deepEqual(readCorsOrigins(undefined), []);
    assert.deepEqual(readCorsOrigins(" https://a.example/, https://b.example "), ["https://a.example", "https://b.example"]);
    assert.throws(() => readCorsOrigins("a.example"), /CORS_ORIGINS/);
    assert.throws(() => readCorsOrigins("https://a.example/app"), /CORS_ORIGINS/);
  });

  it("limits the signed-in reads that the app polls", async () => {
    for (const path of ["/api/v1/matches", "/api/v1/profile", "/api/v1/resume"]) {
      const api = app();
      for (let i = 0; i < 120; i++) assert.equal((await api.request(path, { headers: auth("alice-token") })).status, 200, path);
      const limited = await api.request(path, { headers: auth("alice-token") });
      assert.equal(limited.status, 429, path);
      assert.ok(Number(limited.headers.get("retry-after")) > 0);
    }
  });

  it("limits requests per address before checking tokens", async () => {
    let checked = 0;
    const api = app({
      userIdFromToken: async () => {
        checked++;
        return null;
      },
    });
    const junk = { authorization: "Bearer junk", "x-forwarded-for": "6.6.6.6, 10.0.0.1" };
    for (let i = 0; i < 600; i++) assert.equal((await api.request("/api/v1/profile", { headers: junk })).status, 401);
    assert.equal((await api.request("/api/v1/profile", { headers: junk })).status, 429);
    assert.equal(checked, 600);
  });
});

describe("GET /api/v1/matches/others", () => {
  it("lists the jobs not graded for the token's user", async () => {
    const seen: [string, Record<string, string[] | undefined>][] = [];
    const res = await app({
      listOtherJobs: async (userId, query) => {
        seen.push([userId, query]);
        return { ok: true, jobs: [], nextCursor: "next", total: null };
      },
    }).request("/api/v1/matches/others?limit=20&q=nurse", { headers: auth("bob-token") });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { jobs: [], nextCursor: "next" });
    assert.deepEqual(
      seen.map(([user, query]) => [user, { ...query }]),
      [["bob", { limit: ["20"], q: ["nurse"] }]],
    );
  });

  it("needs a signed-in user", async () => {
    const res = await app().request("/api/v1/matches/others");
    assert.equal(res.status, 401);
  });

  it("refuses a bad query", async () => {
    const res = await app({ listOtherJobs: async () => ({ ok: false, reason: "limit must be a number." }) }).request(
      "/api/v1/matches/others?limit=x",
      { headers: auth("bob-token") },
    );
    assert.equal(res.status, 400);
  });
});

describe("feedback for retraining", () => {
  const JOB = "00000000-0000-4000-8000-000000000001";
  const recorder = (outcome: (userId: string, jobId: string, outcome: 1 | -1) => Promise<void> = async () => {}) => {
    const outcomes: [string, string, number][] = [];
    const seen: [string, string[]][] = [];
    const feedback = {
      seen: async (userId: string, jobIds: string[]) => (seen.push([userId, jobIds]), jobIds.length),
      outcome: async (userId: string, jobId: string, o: 1 | -1) => {
        outcomes.push([userId, jobId, o]);
        await outcome(userId, jobId, o);
      },
    };
    return { outcomes, seen, feedback };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("records Apply as 1 and Undo or Move back as -1, for the signed-in user", async () => {
    const { outcomes, feedback } = recorder();
    const api = app({ setApplied: async (_, __, applied) => (applied ? "2026-12-05T00:00:00Z" : null), feedback });
    await api.request(`/api/v1/matches/${JOB}/applied`, { method: "POST", headers: auth("alice-token") });
    await api.request(`/api/v1/matches/${JOB}/applied`, { method: "DELETE", headers: { ...auth("alice-token"), "x-user-id": "bob" } });
    await settle();
    assert.deepEqual(outcomes, [
      ["alice", JOB, 1],
      ["alice", JOB, -1],
    ]);
  });

  it("tops Yours up after Apply, Undo and Move back by queueing a scoring run for the signed-in user", async () => {
    const queued: string[] = [];
    const api = app({
      setApplied: async (_, __, applied) => (applied ? "2026-12-05T00:00:00Z" : null),
      topUpYours: async (userId) => void queued.push(userId),
    });
    await api.request(`/api/v1/matches/${JOB}/applied`, { method: "POST", headers: auth("alice-token") });
    await api.request(`/api/v1/matches/${JOB}/applied`, { method: "DELETE", headers: auth("alice-token") });
    assert.deepEqual(queued, ["alice", "alice"]);
  });

  it("queues no top-up for a job that isn't open", async () => {
    const queued: string[] = [];
    await app({ setApplied: async () => undefined, topUpYours: async (userId) => void queued.push(userId) }).request(
      `/api/v1/matches/${JOB}/applied`,
      { method: "POST", headers: auth("alice-token") },
    );
    assert.deepEqual(queued, []);
  });

  it("records nothing for a job that isn't open, and a failed recording never fails the move", async () => {
    const missing = recorder();
    await app({ setApplied: async () => undefined, feedback: missing.feedback }).request(`/api/v1/matches/${JOB}/applied`, {
      method: "POST",
      headers: auth("alice-token"),
    });
    await settle();
    assert.deepEqual(missing.outcomes, []);

    const failing = recorder(async () => {
      throw new Error("db down");
    });
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const res = await app({ setApplied: async () => "2026-12-05T00:00:00Z", feedback: failing.feedback }).request(
        `/api/v1/matches/${JOB}/applied`,
        { method: "POST", headers: auth("alice-token") },
      );
      await settle();
      assert.equal(res.status, 200);
      assert.equal(errors.length, 1);
    } finally {
      console.error = log;
    }
  });

  it("takes seen jobs in one batch for the signed-in user, each id once", async () => {
    const { seen, feedback } = recorder();
    const other = "00000000-0000-4000-8000-000000000002";
    const res = await app({ feedback }).request("/api/v1/matches/seen", {
      method: "POST",
      headers: { ...auth("alice-token"), "content-type": "application/json" },
      body: JSON.stringify({ jobIds: [JOB, other, JOB], userId: "bob" }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { recorded: 2 });
    assert.deepEqual(seen, [["alice", [JOB, other]]]);
  });

  it("refuses a seen batch without a token, with bad ids, or of more than 50", async () => {
    const { seen, feedback } = recorder();
    const post = (body: unknown, headers: Record<string, string> = auth("alice-token")) =>
      app({ feedback }).request("/api/v1/matches/seen", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal((await post({ jobIds: [JOB] }, {})).status, 401);
    assert.equal((await post({ jobIds: [] })).status, 400);
    assert.equal((await post({ jobIds: ["not-a-job"] })).status, 400);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    assert.equal((await post({ jobIds: many })).status, 400);
    assert.deepEqual(seen, []);
  });
});
