import type { Page, Route } from "@playwright/test";

// An in-memory stand-in for the API and Supabase auth, so every screen can be clicked through without the database or
// Gemini. Its responses have the API's shapes. A scoring run is followed live on GET /matches/stream: the page's fetch
// of it gets a real stream, fed event by event from here (progress, the best matches first, then the rest, then done).
// Any request can be made to fail on demand (failNext), to check the page rolls back.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

interface Job {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null;
  pay: string | null;
  logoUrl: string | null;
  applyUrl: string | null;
  workMode: "on_site" | "hybrid" | "remote" | null;
  employmentType: "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual" | null;
  postedAt: string | null;
  isFresh: boolean;
  listing: boolean;
}

// Logos are served by this mock: "logo" a small image, "broken" a 404 (the card falls back to the initial), null none.
export const LOGO_HOST = "https://logos.mock.test";
type Logo = "logo" | "broken" | null;

interface Row {
  title: string;
  company: string | null;
  location: string | null;
  mode: Job["workMode"];
  type: Job["employmentType"];
  days: number | null; // posted this many days ago
  score: number | null; // the user's score; null: not on their shortlist (it stays unscored, in More roles)
  matched?: string; // the wanted role it matched
  pay?: string;
  logo?: Logo;
  listing?: boolean;
}

// The last rows are the messy ones real ads bring: very long titles and company names, words too long to wrap, no
// company, no location, no pay, no tags, a job in many places.
const rows: Row[] = [
  {
    title: "2028 Technology Graduate Program",
    company: "Brightwater Bank",
    location: "Sydney NSW +3",
    mode: "hybrid",
    type: "graduate",
    days: 1,
    score: 91,
    matched: "Software Engineer",
    pay: "$78k–$85k",
    logo: "logo",
  },
  {
    title: "Data Engineering Intern",
    company: "Kestrel Data",
    location: "Melbourne VIC",
    mode: "remote",
    type: "internship",
    days: 3,
    score: 84,
    matched: "Software Engineering Intern",
    pay: "$32.50–$40/hr",
    logo: "logo",
  },
  {
    title: "Winter Software Engineering Intern 2027",
    company: "Harbourline Payments",
    location: "Sydney NSW",
    mode: "hybrid",
    type: "internship",
    days: 4,
    score: 77,
    matched: "Software Engineering Intern",
    logo: "broken",
  },
  {
    title: "Frontend Developer (Students)",
    company: "Tessellate",
    location: "Sydney NSW",
    mode: "remote",
    type: "part_time",
    days: 6,
    score: 72,
    matched: "Software Engineer",
    pay: "$40/hr",
  },
  {
    title: "Full Stack Developer, Internal Engineering",
    company: "RFI",
    location: "Sydney NSW",
    mode: "on_site",
    type: "full_time",
    days: 7,
    score: 66,
    matched: "Software Engineer",
    pay: "$95k",
    logo: "logo",
  },
  {
    title: "Junior Data Analyst",
    company: "Atlas Analytics",
    location: "Melbourne VIC",
    mode: "hybrid",
    type: "full_time",
    days: 8,
    score: 61,
    matched: "Software Engineer",
    pay: "From $90k",
  },
  {
    title: "Software Engineer (12-month contract)",
    company: "Southern Grid Energy",
    location: "Parramatta NSW",
    mode: "on_site",
    type: "contract",
    days: 9,
    score: 55,
    matched: "Software Engineer",
    pay: "$650/day",
    logo: "logo",
  },
  {
    title: "IT Support Analyst",
    company: "Pinnacle Logistics",
    location: "Sydney NSW",
    mode: "on_site",
    type: "full_time",
    days: 5,
    score: null,
    pay: "Up to $120k",
  },
  {
    title: "Senior Software Engineer, AI",
    company: "Xero",
    location: "Sydney NSW",
    mode: "hybrid",
    type: "full_time",
    days: 10,
    score: 41,
    matched: "Software Engineer",
    logo: "logo",
  },
  {
    title: "Registered Nurse, Surgical",
    company: "Harbourview Private Hospital",
    location: "Darlinghurst NSW",
    mode: null,
    type: "full_time",
    days: 2,
    score: null,
    logo: "logo",
  },
  {
    title: "Commercial Electrician",
    company: "Brightline Electrical",
    location: "Ipswich QLD",
    mode: "on_site",
    type: null,
    days: null,
    score: null,
  },
  {
    title: "Management Accountant",
    company: "Ledgerline",
    location: "Sydney NSW",
    mode: "hybrid",
    type: "full_time",
    days: 34,
    score: null,
    pay: "$110k–$125k",
  },
  {
    title:
      "Graduate Software Engineer – Cloud Platform, Infrastructure and Site Reliability Engineering (Sydney or Melbourne, 2027 Intake)",
    company: "The Commonwealth Scientific and Industrial Research Organisation (CSIRO) Data61 Digital Research Network",
    location: "Sydney NSW +7",
    mode: "hybrid",
    type: "graduate",
    days: 12,
    score: null,
    pay: "$72,500–$81,250 plus superannuation and a sign-on bonus",
    logo: "broken",
  },
  { title: "Retail Assistant", company: null, location: null, mode: null, type: "casual", days: 15, score: null },
  {
    title: "PlatformReliabilityEngineeringTeamLeadInfrastructureAutomationSpecialist",
    company: "Supercalifragilisticexpialidocious Holdings Proprietary Limited",
    location: "Remote (Australia)",
    mode: "remote",
    type: "full_time",
    days: 16,
    score: null,
    pay: "$150k",
    listing: true,
  },
  {
    title: "Warehouse Operator",
    company: "Kmart Australia",
    location: "Queensland",
    mode: null,
    type: null,
    days: 18,
    score: null,
    logo: "logo",
  },
  {
    title: "Barista",
    company: "Sorrento Lane Café and Wine Bar on the Corner of George and Market Streets",
    location: "Sydney NSW +12",
    mode: "on_site",
    type: "part_time",
    days: null,
    score: null,
  },
];

const filler = (i: number): Row => ({
  title: `Graduate Analyst ${i + 1}`,
  company: `Firm ${i + 1}`,
  location: "Brisbane QLD",
  mode: "on_site",
  type: "graduate",
  days: 40 + i,
  score: null,
});

function toJobs(list: Row[]) {
  return list.map((r, i) => ({
    jobId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    title: r.title,
    company: r.company,
    city: r.location?.split(" ")[0] ?? null,
    state: null,
    location: r.location,
    pay: r.pay ?? null,
    logoUrl: r.logo ? `${LOGO_HOST}/${r.logo}/${i + 1}.svg` : null,
    applyUrl: `https://example.com/careers/${i + 1}`,
    workMode: r.mode,
    employmentType: r.type,
    postedAt: r.days === null ? null : ago(r.days),
    isFresh: r.days !== null && r.days <= 6,
    listing: r.listing ?? false,
    score: r.score,
    matchedTitle: r.matched ?? null,
  }));
}

type MockJob = ReturnType<typeof toJobs>[number];
export const JOBS: MockJob[] = toJobs(rows);
// The jobs a scoring run grades, best first.
export const SHORTLIST = JOBS.filter((j) => j.score !== null).sort((a, b) => b.score! - a.score!);
const newestFirst = (a: Job, b: Job) => (b.postedAt ?? "").localeCompare(a.postedAt ?? "");
// The visitor's feed, and a signed-in user's More roles once every match is scored: newest first.
export const FEED = [...JOBS].sort(newestFirst);
export const MORE = FEED.filter((j) => j.score === null);

const job = (j: MockJob): Job => {
  const { score: _score, matchedTitle: _matched, ...rest } = j;
  return rest;
};
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

const PARSED = {
  summary: "Computer science student.",
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Software Engineering Intern", "Software Engineer", "Frontend Developer"],
  skills: ["TypeScript", "React"],
  experience: [
    {
      title: "Software Engineering Intern",
      company: "Canva",
      start: "2025-12",
      end: "2026-02",
      highlights: ["Built a React and TypeScript feature flag dashboard used by 40 engineers"],
    },
    { title: "Casual Crew Member", company: "Boost Juice", start: "2023", end: null, highlights: [] },
  ],
  education: [
    {
      qualification: "Bachelor of Computer Science",
      institution: "University of New South Wales",
      graduation_year: 2027,
      completed: false,
    },
  ],
  projects: [{ name: "UniEats", description: "A meal deal finder for UNSW students.", tools: ["Next.js"] }],
};

// What failNext can make fail, once: Apply's save, Undo's or Move back's, a profile save, and the scoring stream (its
// connection dropping mid-run, the run failing, or the stream refused).
export type Failure = "apply" | "unapply" | "confirm" | "stream-drop" | "stream-failed" | "stream-refused";
const FAILED_SENTENCES: Record<Failure, string> = {
  apply: "That job is no longer open.",
  unapply: "That job is no longer open.",
  confirm: "We couldn’t save your profile. Try again in a moment.",
  "stream-drop": "",
  "stream-failed": "We couldn’t finish scoring your jobs. Save your profile again to try once more.",
  "stream-refused": "Your session has ended. Sign in again.",
};

export interface MockOptions {
  first?: number; // matches in the stream's first matches event (the contract's best 30)
  stepMs?: number; // the wait between a run's steps
}

export interface MockState {
  profile: Record<string, unknown> | null;
  scored: number; // how many of SHORTLIST the scoring run has saved
  scoring: boolean;
  step: number; // the run's steps so far
  streams: number; // connections to GET /matches/stream
  applied: Map<string, string>;
  resume: "none" | "parsing" | "ready";
  confirms: Record<string, unknown>[];
  appliedCalls: string[];
  signIns: { provider: string; scopes: string | null }[]; // each trip to Google or Microsoft, and the scopes asked for
  // The next request of this kind fails (an HTTP one after delayMs, so the page has shown its result first) with the
  // sentence the server would send.
  failNext: (kind: Failure, delayMs?: number) => void;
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

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DROP = Symbol("drop");

// The page's fetch of the stream returns a Response whose body pulls each chunk from mockStreamNext, so events arrive
// one at a time, as from the server; "drop" errors the body as a lost connection would.
function streamInPage() {
  const realFetch = window.fetch.bind(window);
  type Opened = { id: number; status: number; error?: string };
  type Next = { chunk?: string; end?: boolean; drop?: boolean };
  const w = window as unknown as {
    mockStreamOpen: (auth: string | null) => Promise<Opened>;
    mockStreamNext: (id: number) => Promise<Next>;
    mockStreamClose: (id: number) => Promise<void>;
  };
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/\/api\/v1\/matches\/stream(\?|$)/.test(url)) return realFetch(input, init);
    const opened = await w.mockStreamOpen(new Headers(init?.headers).get("authorization"));
    if (opened.status !== 200)
      return new Response(JSON.stringify({ error: opened.error }), {
        status: opened.status,
        headers: { "content-type": "application/json" },
      });
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await w.mockStreamNext(opened.id);
        if (next.drop) controller.error(new TypeError("network error"));
        else if (next.end) controller.close();
        else controller.enqueue(encoder.encode(next.chunk));
      },
      cancel() {
        void w.mockStreamClose(opened.id);
      },
    });
    init?.signal?.addEventListener("abort", () => void w.mockStreamClose(opened.id));
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

// batch: how many matches each later event of a scoring run brings. extra: plain jobs added to the end of the feed,
// oldest, for lists longer than a page.
export async function mockApi(p: Page, batch = 3, extra = 0, options: MockOptions = {}): Promise<MockState> {
  const { first = 30, stepMs = 350 } = options;
  const jobs = extra ? toJobs([...rows, ...Array.from({ length: extra }, (_, i) => filler(i))]) : JOBS;
  const failures = new Map<Failure, number>();
  const state: MockState = {
    profile: null,
    scored: 0,
    scoring: false,
    step: 0,
    streams: 0,
    applied: new Map(),
    resume: "none",
    confirms: [],
    appliedCalls: [],
    signIns: [],
    failNext: (kind, delayMs = 400) => void failures.set(kind, delayMs),
  };
  // A failure set for this kind of request, used up as it's returned.
  const failing = (kind: Failure): number | null => {
    const delay = failures.get(kind);
    if (delay === undefined) return null;
    failures.delete(kind);
    return delay;
  };
  const scored = () =>
    SHORTLIST.slice(0, state.scored).map((j) => ({
      ...job(j),
      matchScore: j.score! as number | null,
      matchedTitle: j.matchedTitle,
      appliedAt: state.applied.get(j.jobId) ?? null,
    }));
  // The scored matches, then More roles jobs saved to Applied: a match with no score, as the API saves it.
  const matches = () => {
    const graded = scored();
    const known = new Set(graded.map((m) => m.jobId));
    const unscored = jobs
      .filter((j) => state.applied.has(j.jobId) && !known.has(j.jobId))
      .map((j) => ({ ...job(j), matchScore: null, matchedTitle: null, appliedAt: state.applied.get(j.jobId)! }));
    return [...graded, ...unscored];
  };
  const ungraded = () => {
    const graded = new Set(matches().map((m) => m.jobId));
    return jobs
      .filter((j) => !graded.has(j.jobId))
      .map(job)
      .sort(newestFirst);
  };
  const counts = () => {
    const all = matches();
    const open = all.filter((m) => !m.appliedAt).length;
    return { yours: open, more: ungraded().length, applied: all.length - open };
  };

  // The scoring run moves on only while a stream is open, a step at a time: every job scored by the last step, the
  // best `first` matches saved at the first, then `batch` more at each.
  const steps = Math.max(6, 1 + Math.ceil(Math.max(0, SHORTLIST.length - first) / batch));
  const progress = () => ({ scored: Math.round((jobs.length * state.step) / steps), total: jobs.length, found: state.scored });
  const open = new Map<number, { closed: boolean; events: AsyncGenerator<string | typeof DROP> }>();
  async function* run(conn: { closed: boolean }): AsyncGenerator<string | typeof DROP> {
    if (!state.scoring) {
      yield sse("done", { counts: counts() });
      return;
    }
    yield sse("progress", progress());
    if (state.scored) yield sse("matches", { matches: scored() }); // picked up mid-run: the matches saved so far
    while (state.scoring) {
      await sleep(stepMs);
      if (conn.closed) return;
      if (failing("stream-drop") !== null) {
        yield DROP;
        return;
      }
      const before = state.scored;
      state.step += 1;
      state.scored = Math.min(SHORTLIST.length, state.step === 1 ? first : state.scored + batch);
      yield sse("progress", progress());
      if (state.scored > before) yield sse("matches", { matches: scored().slice(before) });
      if (state.step < steps) continue;
      state.scoring = false;
      if (failing("stream-failed") !== null) yield sse("failed", { error: FAILED_SENTENCES["stream-failed"] });
      else yield sse("done", { counts: counts() });
    }
  }
  await p.exposeFunction("mockStreamOpen", (auth: string | null) => {
    if (failing("stream-refused") !== null) return { id: 0, status: 401, error: FAILED_SENTENCES["stream-refused"] };
    if (auth !== `Bearer ${SESSION.access_token}`) return { id: 0, status: 401, error: "Sign in to see your matches." };
    const id = ++state.streams;
    const conn = { closed: false, events: null as unknown as AsyncGenerator<string | typeof DROP> };
    conn.events = run(conn);
    open.set(id, conn);
    return { id, status: 200 };
  });
  await p.exposeFunction("mockStreamNext", async (id: number) => {
    const conn = open.get(id);
    if (!conn || conn.closed) return { end: true };
    const next = await conn.events.next();
    if (next.done) {
      open.delete(id);
      return { end: true };
    }
    if (next.value === DROP) {
      open.delete(id);
      return { drop: true };
    }
    return { chunk: next.value };
  });
  await p.exposeFunction("mockStreamClose", (id: number) => {
    const conn = open.get(id);
    if (conn) conn.closed = true;
    open.delete(id);
  });
  await p.addInitScript(streamInPage);

  // Nothing leaves the machine: the employers' pages Apply opens get an empty page instead, and logos come from here.
  await p.context().route(
    (url) => !LOCAL_HOSTS.has(url.hostname),
    (r) => r.fulfill({ status: 200, contentType: "text/html", body: "" }),
  );
  await p.context().route(`${LOGO_HOST}/**`, (r) => {
    const [, kind, n] = new URL(r.request().url()).pathname.split("/");
    if (kind !== "logo") return r.fulfill({ status: 404, body: "" });
    const hue = (Number.parseInt(n!, 10) * 67) % 360;
    const body = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#fff"/><circle cx="48" cy="48" r="30" fill="hsl(${hue} 60% 45%)"/></svg>`;
    return r.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "cache-control": "max-age=31536000, immutable" }, body });
  });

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
      const list = jobs
        .filter((j) => w.every((x) => `${j.title} ${j.company ?? ""}`.toLowerCase().includes(x)))
        .map(job)
        .sort(newestFirst);
      const { items, nextCursor } = page(list, url);
      return json(route, { jobs: items, nextCursor, total: list.length });
    }
    if (path === "/profile") {
      const shortlist = state.profile ? SHORTLIST.length : 0;
      return json(route, { profile: state.profile, matches: state.scored, scoring: state.scoring, shortlist });
    }
    if (path === "/profile/confirm" && method === "POST") {
      const delay = failing("confirm");
      if (delay !== null) {
        await sleep(delay);
        return json(route, { error: FAILED_SENTENCES.confirm }, 503);
      }
      const body = req.postDataJSON() as Record<string, unknown>;
      state.confirms.push(body);
      state.profile = body;
      state.scored = 0;
      state.step = 0;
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
        return json(route, { resumeId: "r1", status: "parsing", fileName: "liam.pdf" });
      }
      return json(route, { resumeId: "r1", status: "ready", profile: PARSED, fileName: "liam.pdf" });
    }
    if (path === "/matches") {
      const view = url.searchParams.get("view") ?? "yours";
      const w = words(url);
      const all = matches().filter((m) => w.every((x) => `${m.title} ${m.company ?? ""}`.toLowerCase().includes(x)));
      const open = all.filter((m) => !m.appliedAt);
      const inView = view === "applied" ? all.filter((m) => m.appliedAt).sort((a, b) => b.appliedAt!.localeCompare(a.appliedAt!)) : open;
      const { items, nextCursor } = page(inView, url);
      const more = ungraded().filter((j) => w.every((x) => `${j.title} ${j.company ?? ""}`.toLowerCase().includes(x)));
      return json(route, {
        matches: items,
        nextCursor,
        counts: { yours: open.length, more: more.length, applied: all.length - open.length },
      });
    }
    if (path === "/matches/others") {
      const w = words(url);
      const { items, nextCursor } = page(
        ungraded().filter((j) => w.every((x) => `${j.title} ${j.company ?? ""}`.toLowerCase().includes(x))),
        url,
      );
      return json(route, { jobs: items, nextCursor });
    }
    const applied = /^\/matches\/([^/]+)\/applied$/.exec(path);
    if (applied) {
      const id = decodeURIComponent(applied[1]!);
      state.appliedCalls.push(`${method} ${id}`);
      const delay = failing(method === "POST" ? "apply" : "unapply");
      if (delay !== null) {
        await sleep(delay);
        return json(route, { error: FAILED_SENTENCES[method === "POST" ? "apply" : "unapply"] }, 404);
      }
      if (!jobs.some((j) => j.jobId === id)) return json(route, { error: "That job is no longer open." }, 404);
      if (method === "POST") state.applied.set(id, new Date().toISOString());
      else state.applied.delete(id);
      return json(route, { jobId: id, appliedAt: state.applied.get(id) ?? null });
    }
    return json(route, { error: `No mock for ${method} ${path}` }, 500);
  });
  return state;
}
