import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ResolveDeps } from "../resolveRoles.js";
import { fetchListJobs, listingUrl, summarise } from "../listJobs.js";
import { roleKey } from "../../boards/githubList.js";

const REPO = "workopia/Australia-Graduate-Jobs";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Serves active.json with these roles (ids "0", "1", ...), and the README when given; records every URL requested.
function serveList(roles: { company: string; role: string; location: string }[], readme?: string, requested: string[] = []): void {
  const body = JSON.stringify({ asOf: "2026-12-03", count: roles.length, jobs: Object.fromEntries(roles.map((r, i) => [String(i), r])) });
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    if (String(url).endsWith("/data/active.json")) return new Response(body);
    if (readme && String(url).endsWith("/README.md")) return new Response(readme);
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

// A README table row for role id: the list's link for it, its skills, salary and age.
const readmeRow = (id: string, company: string, title: string, place: string, salary: string, skills: string, age: string) =>
  `<tr><td><strong><a href="https://lists.example.com/companies/x?utm_source=github">${company}</a></strong></td><td>${title}</td>` +
  `<td>${place}</td><td><a href="https://lists.example.com/jobs/${id}?utm_source=github">${salary}</a></td><td>${skills}</td>` +
  `<td><a href="https://lists.example.com/jobs/${id}?utm_source=github&amp;utm_medium=repo">Apply →</a></td><td>${age}</td></tr>`;
const readme = (...rows: string[]) =>
  `<table><thead><tr><th>Company</th><th>Role</th><th>Location</th><th>Salary</th><th>Key skills</th><th>Apply</th><th>Age</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;

const noBoardJobs = async (rows: unknown[]) => rows.map(() => null);

const AD_URL = "https://www.acme.com.au/careers/marketing-intern";

// Every employer has a site whose careers page links to the role's ad, which verifies.
const deps: ResolveDeps = {
  knownCompanies: async () => [],
  companyJobs: async () => [],
  fetchBoard: async () => ({ ok: false, reason: "none" }),
  boardAllowed: async () => true,
  addCompany: async () => {
    throw new Error("no board to add");
  },
  ingest: async () => [],
  findSite: async () => ({
    origin: "https://www.acme.com.au",
    hosts: new Set(["acme.com.au"]),
    boards: [],
    links: [{ url: AD_URL, text: "Marketing Intern" }],
    searchUrls: [],
    careerPages: [],
  }),
  probeBoards: async () => [],
  verify: async (url) => ({
    ok: true,
    ad: {
      url,
      title: "Marketing Intern",
      score: 1,
      employer: "Acme",
      description: "<p>Ad</p>",
      datePosted: "2026-11-30",
      employmentType: "INTERN",
      location: "Sydney, NSW",
      inAustralia: true,
      city: "Sydney",
      state: "New South Wales",
    },
  }),
  get: async () => ({ ok: false, reason: "none", transient: false }),
  sitemap: async () => [],
  now: () => Date.parse("2026-12-03T00:00:00Z"),
};

// No employer has a site or a board: every role is kept as the list gives it.
const nowhere: ResolveDeps = { ...deps, findSite: async () => null };

describe("fetchListJobs", () => {
  it("returns the ads found on employers' sites as the list's jobs, with their metadata (a)", async () => {
    serveList([{ company: "Acme", role: "Marketing Intern", location: "Sydney" }]);
    const run = await fetchListJobs(REPO, "list", deps, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    const [job] = run.result.jobs;
    assert.equal(job!.applyUrl, AD_URL);
    assert.equal(job!.companyName, "Acme");
    assert.equal(job!.metadata.employmentType, "internship");
    assert.equal(job!.metadata.postedAt?.slice(0, 10), "2026-11-30");
    assert.equal(summarise(run.outcomes), "careers_site 1");
    assert.deepEqual(
      run.covers.map((c) => [c.type, c.boardJobId]),
      [["a", job!.boardJobId]],
    );
  });

  it("keeps a role whose ad isn't found as the list gives it, with no description (c)", async () => {
    serveList(
      [{ company: "Acme", role: "Marketing Intern", location: "Sydney" }],
      readme(readmeRow("0", "Acme", "Marketing Intern 🆕", "Sydney", "$82,000/yr", "Marketing, Writing", "3d")),
    );
    const run = await fetchListJobs(REPO, "list", nowhere, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    const [job] = run.result.jobs;
    assert.equal(job!.title, "Marketing Intern");
    assert.equal(job!.companyName, "Acme");
    assert.equal(job!.city, "Sydney");
    assert.equal(job!.applyUrl, "https://lists.example.com/jobs/0", "the role's listing, without tracking parameters");
    assert.equal(job!.raw.description, undefined);
    assert.deepEqual(job!.raw.key_skills, ["Marketing", "Writing"]);
    assert.equal(job!.raw.salary, "$82,000/yr");
    assert.equal(job!.metadata.postedAt?.slice(0, 10), "2026-11-30");
    assert.equal(job!.metadata.employmentType, "internship", "read from the title, like any job's");
    assert.deepEqual(
      run.covers.map((c) => [c.type, c.role.ids]),
      [["c", ["0"]]],
    );
  });

  it("leaves out a salary the list marks as its own estimate", async () => {
    serveList(
      [{ company: "Acme", role: "Marketing Intern", location: "Sydney" }],
      readme(readmeRow("0", "Acme", "Marketing Intern", "Sydney", "A$50k–80k*", "Marketing, Writing", "today")),
    );
    const run = await fetchListJobs(REPO, "list", nowhere, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs[0]!.raw.salary, null);
  });

  it("keeps expressions of interest, talent pools and roles placed outside Australia", async () => {
    serveList([
      { company: "Pitcher Partners", role: "Expressions Of Interest: 2027/2028 Spark Intern Program", location: "Melbourne" },
      { company: "UNSW", role: "Casual Academic Talent Pool", location: "Sydney" },
      { company: "Kilo", role: "Operations Intern", location: "Vienna" },
    ]);
    const run = await fetchListJobs(REPO, "list", nowhere, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs.length, 3);
    assert.deepEqual(
      run.covers.map((c) => c.type),
      ["c", "c", "c"],
    );
    const vienna = run.result.jobs.find((job) => job.title === "Operations Intern")!;
    assert.equal(vienna.city, null);
    assert.equal(vienna.locationText, "Vienna");
  });

  it("keeps the role as listed when the employer's ad says applications have closed", async () => {
    serveList(
      [{ company: "Acme", role: "Marketing Intern", location: "Sydney" }],
      readme(readmeRow("0", "Acme", "Marketing Intern", "Sydney", "-", "Marketing", "1w")),
    );
    const closed: ResolveDeps = {
      ...deps,
      verify: async (url, role, hosts) => {
        const check = await deps.verify(url, role, hosts);
        return check.ok ? { ok: true, ad: { ...check.ad, description: "<p>Applications have now closed.</p>" } } : check;
      },
    };
    const run = await fetchListJobs(REPO, "list", closed, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs[0]!.applyUrl, "https://lists.example.com/jobs/0");
    assert.equal(run.covers[0]!.type, "c");
  });

  it("holds no copy of a role an employer's board lists: that board's job covers it (b)", async () => {
    serveList([
      { company: "Acme", role: "Marketing Intern", location: "Sydney" },
      { company: "Bravo", role: "Data Intern", location: "Perth" },
    ]);
    const known: ResolveDeps = {
      ...nowhere,
      knownCompanies: async () => [{ id: "acme", name: "Acme", job_board: "greenhouse", company_board_id: "acme" }],
      companyJobs: async () => [
        {
          id: "job-1",
          company_id: "acme",
          board_job_id: "1",
          title: "Marketing Intern",
          city: "Sydney",
          state: "New South Wales",
          apply_url: null,
        },
      ],
    };
    // Bravo's role matches a posting on Bravo's board exactly: the same title in the same place.
    const run = await fetchListJobs(
      REPO,
      "list",
      known,
      async () => new Map(),
      async (rows) => rows.map((row) => (row.title === "Data Intern" ? "job-2" : null)),
    );
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs.length, 0);
    assert.deepEqual(
      run.covers.map((c) => [c.type, c.jobId]),
      [
        ["b", "job-1"],
        ["b", "job-2"],
      ],
    );
  });

  it("makes one job of two roles found at the same ad, covering both", async () => {
    serveList([
      { company: "Acme", role: "Marketing Intern", location: "Sydney" },
      { company: "Acme", role: "Marketing Intern", location: "Sydney NSW" },
    ]);
    const run = await fetchListJobs(REPO, "list", deps, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs.length, 1);
    assert.deepEqual(
      run.covers.map((c) => [c.type, c.boardJobId]),
      [
        ["a", run.result.jobs[0]!.boardJobId],
        ["a", run.result.jobs[0]!.boardJobId],
      ],
    );
  });

  it("keeps a role the list names no employer for as listed, with no company", async () => {
    serveList([{ company: "", role: "Graduate Engineer", location: "Perth" }]);
    let searched = 0;
    const run = await fetchListJobs(
      REPO,
      "list",
      { ...nowhere, findSite: async () => (searched++, null) },
      async () => new Map(),
      noBoardJobs,
    );
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs[0]!.companyName, null);
    assert.equal(searched, 0);
    assert.equal(run.covers[0]!.type, "c");
  });

  it("never requests the list's own site: its links are only stored", async () => {
    const requested: string[] = [];
    serveList(
      [{ company: "Acme", role: "Marketing Intern", location: "Sydney" }],
      readme(readmeRow("0", "Acme", "Marketing Intern", "Sydney", "-", "Marketing", "1w")),
      requested,
    );
    const record = (url: string) => requested.push(url);
    const watched: ResolveDeps = {
      ...nowhere,
      verify: async (url, role, hosts) => (record(url), deps.verify(url, role, hosts)),
      get: async (url) => (record(url), deps.get(url)),
      sitemap: async (origin) => (record(origin), []),
    };
    const run = await fetchListJobs(REPO, "list", watched, async () => new Map(), noBoardJobs);
    assert.ok(run.result.ok);
    assert.equal(run.result.jobs[0]!.applyUrl, "https://lists.example.com/jobs/0");
    assert.ok(requested.length > 0);
    assert.ok(
      requested.every((url) => !new URL(url).hostname.endsWith("lists.example.com")),
      requested.join(", "),
    );
  });

  it("fails, closing nothing, when GitHub can't be read", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as typeof fetch;
    const run = await fetchListJobs(REPO, "list", deps, async () => new Map(), noBoardJobs);
    assert.equal(run.result.ok, false);
  });

  it("fails, closing nothing, when the list suddenly names few of the roles it held", async () => {
    serveList([{ company: "Acme", role: "Marketing Intern", location: "Sydney" }]);
    const held = new Map(
      Array.from({ length: 20 }, (_, i) => [
        roleKey("Acme", `Role ${i}`, "Sydney"),
        { source: "employer_ad", method: "sitemap", url: `https://acme.com.au/${i}`, title: `Role ${i}` },
      ]),
    );
    const run = await fetchListJobs(REPO, "list", deps, async () => held, noBoardJobs);
    assert.equal(run.result.ok, false);
    assert.match(!run.result.ok ? run.result.reason : "", /format change/);
  });

  it("closes the roles that left the list: they aren't in the jobs it returns", async () => {
    serveList([{ company: "Acme", role: "Marketing Intern", location: "Sydney" }]);
    const gone = roleKey("Acme", "Old Role", "Sydney");
    const run = await fetchListJobs(
      REPO,
      "list",
      deps,
      async () => new Map([[gone, { source: "employer_ad", method: "sitemap", url: "https://acme.com.au/old", title: "Old Role" }]]),
      noBoardJobs,
    );
    assert.ok(run.result.ok);
    assert.ok(!run.result.jobs.some((job) => job.boardJobId === gone));
  });
});

describe("listingUrl", () => {
  it("names each board's listing request, for its robots.txt check", () => {
    assert.equal(listingUrl("greenhouse", "acme"), "https://boards-api.greenhouse.io/v1/boards/acme/jobs");
    assert.equal(listingUrl("workday", "acme.wd3/Careers"), "https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/Careers/jobs");
    assert.equal(listingUrl("smartrecruiters", "Acme"), null);
  });
});
