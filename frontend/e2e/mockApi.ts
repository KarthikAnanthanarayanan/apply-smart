import type { Page, Route } from "@playwright/test";

// An in-memory stand-in for the API and Supabase auth, so every screen can be clicked through without the database or
// Gemini. Its responses have the API's shapes; a scoring run saves the user's matches a few at a time.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

interface Job {
  jobId: string;
  title: string;
  company: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  location: string;
  applyUrl: string;
  lastUpdated: string;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean;
}

const rows: [string, string, string, string | null, string | null, number | null, number][] = [
  ["2028 Technology Graduate Program", "Brightwater Bank", "Sydney NSW", "hybrid", "graduate", 1, 91],
  ["Data Engineering Intern", "Kestrel Data", "Melbourne VIC", "remote", "internship", 3, 84],
  ["Winter Software Engineering Intern 2027", "Harbourline Payments", "Sydney NSW", "hybrid", "internship", 4, 77],
  ["Frontend Developer (Students)", "Tessellate", "Sydney NSW", "remote", "part_time", 6, 72],
  ["Full Stack Developer, Internal Engineering", "RFI", "Sydney NSW", "on_site", "full_time", 7, 66],
  ["Junior Data Analyst", "Atlas Analytics", "Melbourne VIC", "hybrid", "full_time", 8, 61],
  ["Software Engineer (12-month contract)", "Southern Grid Energy", "Parramatta NSW", "on_site", "contract", 9, 55],
  ["IT Support Analyst", "Pinnacle Logistics", "Sydney NSW", "on_site", "full_time", 5, 48],
  ["Senior Software Engineer, AI", "Xero", "Sydney NSW", "hybrid", "full_time", 10, 41],
  ["Registered Nurse, Surgical", "Harbourview Private Hospital", "Darlinghurst NSW", null, "full_time", 2, 12],
  ["Commercial Electrician", "Brightline Electrical", "Ipswich QLD", "on_site", null, null, 9],
  ["Management Accountant", "Ledgerline", "Sydney NSW", "hybrid", "full_time", 34, 18],
];

export const JOBS: (Job & { score: number })[] = rows.map(([title, company, location, workMode, employmentType, days, score], i) => ({
  jobId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  title,
  company,
  city: location.split(" ")[0]!,
  state: null,
  remote: workMode === "remote",
  location,
  applyUrl: `https://example.com/careers/${i + 1}`,
  lastUpdated: ago(days ?? 40),
  workMode,
  employmentType,
  postedAt: days === null ? null : ago(days),
  isFresh: days !== null && days <= 6,
  score,
}));

const job = (j: (typeof JOBS)[number]): Job => {
  const { score: _score, ...rest } = j;
  return rest;
};

const PARSED = {
  summary: "Computer science student.",
  city: "Sydney",
  state: "New South Wales",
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
  scored: number; // how many of JOBS the scoring run has saved
  scoring: boolean;
  applied: Map<string, string>;
  resume: "none" | "parsing" | "ready";
  confirms: Record<string, unknown>[];
  appliedCalls: string[];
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
  const state: MockState = { profile: null, scored: 0, scoring: false, applied: new Map(), resume: "none", confirms: [], appliedCalls: [] };
  const matches = () =>
    JOBS.slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, state.scored)
      .map((j) => ({
        ...job(j),
        matchScore: j.score,
        reasons: j.score >= 60 ? [`Your Canva internship covers the ${j.title.split(" ")[0]} work they ask for`] : [],
        checks: j.score < 75 ? ["They ask for SQL, which isn’t on your resume"] : [],
        scoredAt: ago(0),
        appliedAt: state.applied.get(j.jobId) ?? null,
      }));

  await p.route("**/auth/v1/settings**", (r) => json(r, { external: { google: false } }));
  await p.route("**/auth/v1/otp**", (r) => json(r, {}));
  await p.route("**/auth/v1/verify**", (r) => json(r, SESSION));
  await p.route("**/auth/v1/user**", (r) => json(r, SESSION.user));
  await p.route("**/auth/v1/logout**", (r) => r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }));
  await p.route("**/realtime/v1/**", (r) => r.abort());

  await p.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const method = req.method();

    if (path === "/stats") return json(route, { jobs: 14774, employers: 1132, standardTitles: 2942 });
    if (path === "/jobs") {
      const w = words(url);
      const list = JOBS.filter((j) => w.every((x) => `${j.title} ${j.company}`.toLowerCase().includes(x)))
        .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
        .map(job);
      const { items, nextCursor } = page(list, url);
      return json(route, { jobs: items, nextCursor, total: list.length });
    }
    if (path === "/profile") {
      if (state.scoring) {
        state.scored = Math.min(JOBS.length, state.scored + batch);
        if (state.scored === JOBS.length) state.scoring = false;
      }
      return json(route, { profile: state.profile, matches: state.scored, scoring: state.scoring });
    }
    if (path === "/profile/confirm" && method === "POST") {
      const body = req.postDataJSON() as Record<string, unknown>;
      state.confirms.push(body);
      state.profile = { ...body, state: body.state ?? null, city: body.city ?? null };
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
      const inView =
        view === "applied"
          ? all.filter((m) => m.appliedAt).sort((a, b) => b.appliedAt!.localeCompare(a.appliedAt!))
          : view === "yours"
            ? open.filter((m) => m.matchScore >= 60)
            : view === "more"
              ? open.filter((m) => m.matchScore < 60)
              : open;
      const { items, nextCursor } = page(inView, url);
      const counts = {
        yours: open.filter((m) => m.matchScore >= 60).length,
        more: open.filter((m) => m.matchScore < 60).length,
        applied: all.length - open.length,
      };
      return json(route, { matches: items, nextCursor, counts });
    }
    const applied = /^\/matches\/([^/]+)\/applied$/.exec(path);
    if (applied) {
      const id = decodeURIComponent(applied[1]!);
      state.appliedCalls.push(`${method} ${id}`);
      if (method === "POST") state.applied.set(id, new Date().toISOString());
      else state.applied.delete(id);
      return json(route, { jobId: id, appliedAt: state.applied.get(id) ?? null });
    }
    if (path === "/account" && method === "DELETE") {
      Object.assign(state, { profile: null, scored: 0, scoring: false, resume: "none" });
      state.applied.clear();
      return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
    }
    return json(route, { error: `No mock for ${method} ${path}` }, 500);
  });
  return state;
}
