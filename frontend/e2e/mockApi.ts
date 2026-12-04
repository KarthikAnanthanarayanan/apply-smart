import type { Page, Route } from "@playwright/test";

// An in-memory stand-in for the API and Supabase auth, so every screen can be clicked through without the database or
// Gemini. Its responses have the API's shapes; a scoring run grades the user's shortlist a few jobs at a time.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

interface Job {
  jobId: string;
  title: string;
  company: string;
  city: string | null;
  state: string | null;
  location: string;
  applyUrl: string;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean;
  listing: boolean;
}

// The last two columns: the user's score, null for a job not on their shortlist (it stays ungraded, in More roles), and
// the requirements they may not meet.
const rows: [string, string, string, string | null, string | null, number | null, number | null, string[]][] = [
  ["2028 Technology Graduate Program", "Brightwater Bank", "Sydney NSW", "hybrid", "graduate", 1, 91, []],
  ["Data Engineering Intern", "Kestrel Data", "Melbourne VIC", "remote", "internship", 3, 84, ["2028 grads only"]],
  ["Winter Software Engineering Intern 2027", "Harbourline Payments", "Sydney NSW", "hybrid", "internship", 4, 77, []],
  ["Frontend Developer (Students)", "Tessellate", "Sydney NSW", "remote", "part_time", 6, 72, []],
  ["Full Stack Developer, Internal Engineering", "RFI", "Sydney NSW", "on_site", "full_time", 7, 66, []],
  ["Junior Data Analyst", "Atlas Analytics", "Melbourne VIC", "hybrid", "full_time", 8, 61, []],
  ["Software Engineer (12-month contract)", "Southern Grid Energy", "Parramatta NSW", "on_site", "contract", 9, 55, ["2+ yrs experience"]],
  ["IT Support Analyst", "Pinnacle Logistics", "Sydney NSW", "on_site", "full_time", 5, null, []],
  ["Senior Software Engineer, AI", "Xero", "Sydney NSW", "hybrid", "full_time", 10, 41, ["5+ yrs experience"]],
  ["Registered Nurse, Surgical", "Harbourview Private Hospital", "Darlinghurst NSW", null, "full_time", 2, null, []],
  ["Commercial Electrician", "Brightline Electrical", "Ipswich QLD", "on_site", null, null, null, []],
  ["Management Accountant", "Ledgerline", "Sydney NSW", "hybrid", "full_time", 34, null, []],
];

export const JOBS: (Job & { score: number | null; blockers: string[] })[] = rows.map(
  ([title, company, location, workMode, employmentType, days, score, blockers], i) => ({
    jobId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    title,
    company,
    city: location.split(" ")[0]!,
    state: null,
    location,
    applyUrl: `https://example.com/careers/${i + 1}`,
    workMode,
    employmentType,
    postedAt: days === null ? null : ago(days),
    isFresh: days !== null && days <= 6,
    listing: false,
    score,
    blockers,
  }),
);
// The jobs a scoring run grades, best first.
export const SHORTLIST = JOBS.filter((j) => j.score !== null).sort((a, b) => b.score! - a.score!);

const job = (j: (typeof JOBS)[number]): Job => {
  const { score: _score, blockers: _blockers, ...rest } = j;
  return rest;
};
const newestFirst = (a: Job, b: Job) => (b.postedAt ?? "").localeCompare(a.postedAt ?? "");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

const PARSED = {
  summary: "Computer science student.",
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Software Engineer", "Frontend Developer"],
  skills: ["TypeScript", "React"],
  experience: [
    {
      title: "Software Engineering Intern",
      company: "Canva",
      start: "Dec 2025",
      end: "Feb 2026",
      highlights: ["Built a React and TypeScript feature flag dashboard used by 40 engineers"],
    },
  ],
  education: ["Bachelor of Computer Science, University of New South Wales (2027)"],
  projects: [{ name: "UniEats", description: "A meal deal finder for UNSW students.", tools: ["Next.js"] }],
};

export interface MockState {
  profile: Record<string, unknown> | null;
  scored: number; // how many of SHORTLIST the scoring run has graded
  scoring: boolean;
  applied: Map<string, string>;
  resume: "none" | "parsing" | "ready";
  confirms: Record<string, unknown>[];
  appliedCalls: string[];
  signIns: { provider: string; scopes: string | null }[]; // each trip to Google or Microsoft, and the scopes asked for
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });

function words(url: URL): string[] {
  return (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

function page<T>(items: T[], url: URL) {
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const from = Number(url.searchParams.get("cursor") ?? 0);
  return { items: items.slice(from, from + limit), nextCursor: from + limit < items.length ? String(from + limit) : null };
}

const USER = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", role: "authenticated", email: "liam@example.com" };
const SESSION = {
  access_token: "e2e-token",
  token_type: "bearer",
  expires_in: 3600 * 24,
  expires_at: Math.floor(NOW / 1000) + 3600 * 24,
  refresh_token: "e2e-refresh",
  user: { ...USER, user_metadata: { full_name: "Liam Nguyen" }, app_metadata: {} },
};

export async function mockApi(p: Page, batch = 3): Promise<MockState> {
  const state: MockState = {
    profile: null,
    scored: 0,
    scoring: false,
    applied: new Map(),
    resume: "none",
    confirms: [],
    appliedCalls: [],
    signIns: [],
  };
  const matches = () =>
    SHORTLIST.slice(0, state.scored).map((j) => ({
      ...job(j),
      matchScore: j.score!,
      blockers: j.blockers,
      appliedAt: state.applied.get(j.jobId) ?? null,
    }));
  const ungraded = () => {
    const graded = new Set(matches().map((m) => m.jobId));
    return JOBS.filter((j) => !graded.has(j.jobId))
      .map(job)
      .sort(newestFirst);
  };

  // Nothing leaves the machine: fonts and the employers' pages Apply opens get an empty page instead.
  await p.context().route(
    (url) => !LOCAL_HOSTS.has(url.hostname),
    (r) => r.fulfill({ status: 200, contentType: "text/html", body: "" }),
  );

  // Google or Microsoft says yes at once: the browser goes straight back to the page it left, with a code that
  // supabase-js exchanges for the session. state.signIns counts each provider and the scopes it was asked for.
  await p.route("**/auth/v1/authorize**", (r) => {
    const url = new URL(r.request().url());
    state.signIns.push({ provider: url.searchParams.get("provider")!, scopes: url.searchParams.get("scopes") });
    const back = new URL(url.searchParams.get("redirect_to")!);
    back.searchParams.set("code", "e2e-code");
    return r.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await p.route("**/auth/v1/token?grant_type=pkce**", (r) => json(r, SESSION));
  await p.route("**/auth/v1/user**", (r) => json(r, SESSION.user));
  await p.route("**/auth/v1/logout**", (r) => r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }));
  await p.route("**/realtime/v1/**", (r) => r.abort());

  await p.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const method = req.method();

    if (path === "/stats") return json(route, { jobs: 14774, employers: 1132 });
    if (path === "/jobs") {
      const w = words(url);
      const list = JOBS.filter((j) => w.every((x) => `${j.title} ${j.company}`.toLowerCase().includes(x)))
        .map(job)
        .sort(newestFirst);
      const { items, nextCursor } = page(list, url);
      return json(route, { jobs: items, nextCursor, total: list.length });
    }
    if (path === "/profile") {
      if (state.scoring) {
        state.scored = Math.min(SHORTLIST.length, state.scored + batch);
        if (state.scored === SHORTLIST.length) state.scoring = false;
      }
      const shortlist = state.profile ? SHORTLIST.length : 0;
      return json(route, { profile: state.profile, matches: state.scored, scoring: state.scoring, shortlist });
    }
    if (path === "/profile/confirm" && method === "POST") {
      const body = req.postDataJSON() as Record<string, unknown>;
      state.confirms.push(body);
      state.profile = body;
      state.scored = 0;
      state.scoring = true;
      return json(route, { ok: true, unmappedRoles: [], errors: [] });
    }
    if (path === "/resume" && method === "POST") {
      state.resume = "parsing";
      return json(route, { resumeId: "r1", status: "parsing" });
    }
    if (path === "/resume") {
      if (state.resume === "none") return json(route, { error: "No resume." }, 404);
      if (state.resume === "parsing") {
        state.resume = "ready";
        return json(route, { resumeId: "r1", status: "parsing" });
      }
      return json(route, { resumeId: "r1", status: "ready", profile: PARSED });
    }
    if (path === "/matches") {
      const view = url.searchParams.get("view") ?? "open";
      const w = words(url);
      const all = matches().filter((m) => w.every((x) => `${m.title} ${m.company}`.toLowerCase().includes(x)));
      const open = all.filter((m) => !m.appliedAt);
      const inView = view === "applied" ? all.filter((m) => m.appliedAt).sort((a, b) => b.appliedAt!.localeCompare(a.appliedAt!)) : open;
      const { items, nextCursor } = page(inView, url);
      const more = ungraded().filter((j) => w.every((x) => `${j.title} ${j.company}`.toLowerCase().includes(x)));
      const counts = { yours: open.length, more: more.length, applied: all.length - open.length };
      return json(route, { matches: items, nextCursor, counts });
    }
    if (path === "/matches/others") {
      const w = words(url);
      const { items, nextCursor } = page(
        ungraded().filter((j) => w.every((x) => `${j.title} ${j.company}`.toLowerCase().includes(x))),
        url,
      );
      return json(route, { jobs: items, nextCursor });
    }
    const applied = /^\/matches\/([^/]+)\/applied$/.exec(path);
    if (applied) {
      const id = decodeURIComponent(applied[1]!);
      state.appliedCalls.push(`${method} ${id}`);
      if (method === "POST") state.applied.set(id, new Date().toISOString());
      else state.applied.delete(id);
      return json(route, { jobId: id, appliedAt: state.applied.get(id) ?? null });
    }
    return json(route, { error: `No mock for ${method} ${path}` }, 500);
  });
  return state;
}
