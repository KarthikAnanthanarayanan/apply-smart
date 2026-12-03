import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KnownCompany, KnownJob } from "../../../../../database/queries/lists.js";
import type { ListRole } from "../../boards/githubList.js";
import type { AtsJob, FetchJobsResult, JobBoard } from "../../boards/shared/http.js";
import type { EmployerSite } from "../employerSites.js";
import {
  adJob,
  bestJob,
  listedJob,
  resolveRoles,
  slugWords,
  storedAd,
  urlWords,
  type ResolveDeps,
  type StoredAd,
} from "../resolveRoles.js";
import type { Verification, VerifiedAd } from "../verifyAd.js";

const NOW = Date.parse("2026-12-03T10:00:00Z");

function role(company: string, title: string, city: string | null = "Sydney", state: string | null = "New South Wales"): ListRole {
  return {
    key: `${company}|${title}|${city}`.toLowerCase(),
    ids: [],
    company,
    title,
    location: city,
    city,
    state,
    placeKnown: true,
    link: null,
    skills: [],
    salary: null,
    postedAt: null,
  };
}

function ad(url: string, title: string, fields: Partial<VerifiedAd> = {}): VerifiedAd {
  return {
    url,
    title,
    score: 0.9,
    employer: null,
    description: "<p>The employer's own description.</p>",
    datePosted: "2026-11-20",
    employmentType: "INTERN",
    location: "Sydney, NSW, AU",
    inAustralia: true,
    city: "Sydney",
    state: "New South Wales",
    ...fields,
  };
}

function boardJob(boardJobId: string, title: string, fields: Partial<AtsJob> = {}): AtsJob {
  return {
    boardJobId,
    title,
    city: "Sydney",
    state: "New South Wales",
    country: "Australia",
    applyUrl: `https://boards.greenhouse.io/acme/jobs/${boardJobId}`,
    raw: {},
    updatedAt: null,
    metadata: { workMode: null, employmentType: null, postedAt: null },
    ...fields,
  };
}

function site(origin: string, fields: Partial<EmployerSite> = {}): EmployerSite {
  return {
    origin,
    hosts: new Set([new URL(origin).hostname.replace(/^www\./, "")]),
    boards: [],
    links: [],
    searchUrls: [],
    careerPages: [],
    ...fields,
  };
}

// Fake world: companies and their jobs, boards and their listings, sites, sitemaps, and pages verifyAd accepts.
interface World {
  companies?: KnownCompany[];
  jobs?: KnownJob[];
  boards?: Record<string, FetchJobsResult>; // "greenhouse:acme"
  disallowed?: string[]; // boards robots.txt disallows
  sites?: Record<string, EmployerSite>;
  probes?: Record<string, { jobBoard: JobBoard; boardId: string }[]>;
  ads?: Record<string, Verification>; // url -> verdict
  pages?: Record<string, string>; // search result pages
  sitemaps?: Record<string, string[]>;
  failFor?: string; // an employer whose site lookup throws
}

function deps(world: World) {
  const calls = { fetched: [] as string[], verified: [] as string[], added: [] as string[], ingested: [] as string[] };
  const companies = [...(world.companies ?? [])];
  const jobs = [...(world.jobs ?? [])];
  const d: ResolveDeps = {
    knownCompanies: async () => companies,
    companyJobs: async (ids) => jobs.filter((job) => ids.includes(job.company_id)),
    fetchBoard: async (jobBoard, boardId) => {
      calls.fetched.push(`${jobBoard}:${boardId}`);
      return world.boards?.[`${jobBoard}:${boardId}`] ?? { ok: false, reason: "HTTP 404" };
    },
    boardAllowed: async (jobBoard, boardId) => !(world.disallowed ?? []).includes(`${jobBoard}:${boardId}`),
    addCompany: async (company) => {
      calls.added.push(`${company.job_board}:${company.company_board_id}`);
      const row = { id: `new-${company.company_board_id}`, ...company };
      companies.push(row);
      return row;
    },
    ingest: async (company) => {
      calls.ingested.push(company.id);
      const listing = world.boards?.[`${company.job_board}:${company.company_board_id}`];
      if (listing?.ok)
        for (const job of listing.jobs)
          jobs.push({
            id: `job-${job.boardJobId}`,
            company_id: company.id,
            board_job_id: job.boardJobId,
            title: job.title,
            city: job.city,
            state: job.state,
            apply_url: job.applyUrl,
          });
      return [];
    },
    findSite: async (employer) => {
      if (employer === world.failFor) throw new Error("boom");
      return world.sites?.[employer] ?? null;
    },
    probeBoards: async (employer) => world.probes?.[employer] ?? [],
    verify: async (url) => {
      calls.verified.push(url);
      return world.ads?.[url] ?? { ok: false, reason: "HTTP 404", transient: false, gone: true };
    },
    get: async (url) =>
      world.pages?.[url]
        ? { ok: true, status: 200, url, text: world.pages[url]!, contentType: "text/html" }
        : { ok: false, status: 404, reason: "HTTP 404", transient: false },
    sitemap: async (origin) => world.sitemaps?.[origin] ?? [],
    now: () => NOW,
  };
  return { d, calls };
}

describe("bestJob", () => {
  it("takes the closest title in a place that fits, at or above the threshold", () => {
    const r = role("Acme", "Graduate Software Engineer");
    const jobs = [
      { title: "Software Engineer Graduate", city: "Melbourne", state: "Victoria" },
      { title: "Graduate Software Engineer - 2027", city: "Sydney", state: "New South Wales" },
      { title: "Graduate Accountant", city: "Sydney", state: "New South Wales" },
    ];
    assert.equal(bestJob(r, jobs)?.job, jobs[1]);
    assert.equal(bestJob(r, [jobs[2]!]), null, "a different role isn't taken");
    assert.equal(bestJob(r, [jobs[0]!]), null, "another state isn't taken");
  });
});

describe("resolveRoles", () => {
  it("a: matches a role to a job we already fetch from the employer's board", async () => {
    const { d, calls } = deps({
      companies: [{ id: "c1", name: "Acme Pty Ltd", job_board: "greenhouse", company_board_id: "acme" }],
      jobs: [
        {
          id: "j1",
          company_id: "c1",
          board_job_id: "1",
          title: "Software Engineering Intern",
          city: "Sydney",
          state: "New South Wales",
          apply_url: "https://boards.greenhouse.io/acme/jobs/1",
        },
      ],
    });
    const { outcomes } = await resolveRoles("list", [role("ACME", "Software Engineer Intern")], new Map(), d);
    assert.equal(outcomes[0]!.status, "resolved");
    assert.equal(outcomes[0]!.method, "our_data");
    assert.equal(outcomes[0]!.jobId, "j1");
    assert.ok(outcomes[0]!.score! >= 0.75);
    assert.deepEqual(calls.fetched, [], "nothing fetched for a role our data has");
  });

  it("b: adds a board answering to the employer's name that lists the role, fetches it, and resolves to its job", async () => {
    const { d, calls } = deps({
      probes: { "Bright Bank": [{ jobBoard: "lever", boardId: "brightbank" }] },
      boards: {
        "lever:brightbank": { ok: true, jobs: [boardJob("x1", "Technology Graduate Program 2027"), boardJob("x2", "Senior Engineer")] },
      },
    });
    const { outcomes, added } = await resolveRoles("list", [role("Bright Bank", "2027 Technology Graduate Program")], new Map(), d);
    assert.deepEqual(calls.added, ["lever:brightbank"]);
    assert.deepEqual(calls.ingested, ["new-brightbank"]);
    assert.equal(added.length, 1);
    assert.equal(outcomes[0]!.method, "live_board");
    assert.equal(outcomes[0]!.jobId, "job-x1");
  });

  it("b: doesn't add a board that merely shares the slug: not linked, another name, and not listing the role", async () => {
    const { d, calls } = deps({
      probes: { Kilo: [{ jobBoard: "greenhouse", boardId: "kilo" }] },
      boards: { "greenhouse:kilo": { ok: true, companyName: "Kilo Health (Lithuania)", jobs: [boardJob("k1", "Data Scientist")] } },
    });
    const { outcomes } = await resolveRoles("list", [role("Kilo", "Operations Intern")], new Map(), d);
    assert.deepEqual(calls.added, []);
    assert.equal(outcomes[0]!.status, "skipped");
  });

  it("b: names an added board as the list does when the board's own name is a shorter form of it", async () => {
    const { d } = deps({
      probes: { "Tennis Australia": [{ jobBoard: "lever", boardId: "tennis" }] },
      boards: { "lever:tennis": { ok: true, companyName: "Tennis", jobs: [boardJob("t1", "Media Officer")] } },
    });
    const { added } = await resolveRoles("list", [role("Tennis Australia", "Media Officer")], new Map(), d);
    assert.deepEqual(
      added.map((company) => company.name),
      ["Tennis Australia"],
    );
  });

  it("b: never reads a board robots.txt disallows, nor SmartRecruiters", async () => {
    const { d, calls } = deps({
      probes: {
        Acme: [
          { jobBoard: "greenhouse", boardId: "acme" },
          { jobBoard: "smartrecruiters", boardId: "Acme" },
        ],
      },
      disallowed: ["greenhouse:acme"],
      boards: { "greenhouse:acme": { ok: true, jobs: [boardJob("1", "Marketing Intern")] } },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Marketing Intern")], new Map(), d);
    assert.deepEqual(calls.fetched, []);
    assert.equal(outcomes[0]!.status, "skipped");
  });

  it("b: a board already in companies is matched from our data, not added again", async () => {
    const { d, calls } = deps({
      companies: [{ id: "c9", name: "Totally Different Name", job_board: "workday", company_board_id: "acme.wd3/Careers" }],
      jobs: [
        {
          id: "j9",
          company_id: "c9",
          board_job_id: "R1",
          title: "Marketing Intern",
          city: "Sydney",
          state: "New South Wales",
          apply_url: "https://acme.wd3.myworkdayjobs.com/Careers/job/R1",
        },
      ],
      sites: { Acme: site("https://www.acme.com.au", { boards: [{ jobBoard: "workday", boardId: "ACME.wd3/Careers" }] }) },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Marketing Intern")], new Map(), d);
    assert.equal(outcomes[0]!.method, "our_data");
    assert.equal(outcomes[0]!.jobId, "j9");
    assert.deepEqual(calls.added, []);
  });

  it("c: verifies the careers page link whose text is the role", async () => {
    const url = "https://www.acme.com.au/careers/marketing-intern";
    const { d, calls } = deps({
      sites: {
        Acme: site("https://www.acme.com.au", {
          links: [
            { url: "https://www.acme.com.au/about", text: "About us" },
            { url, text: "Marketing Intern (Summer)" },
          ],
        }),
      },
      ads: { [url]: { ok: true, ad: ad(url, "Marketing Intern") } },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Marketing Intern")], new Map(), d);
    assert.equal(outcomes[0]!.method, "careers_site");
    assert.equal(outcomes[0]!.applyUrl, url);
    assert.deepEqual(calls.verified, [url], "only the candidate link is fetched");
  });

  it("c: searches the careers site's search form", async () => {
    const url = "https://jobs.acme.com.au/job/123";
    const { d } = deps({
      sites: { Acme: site("https://www.acme.com.au", { searchUrls: ["https://www.acme.com.au/search?q={q}"] }) },
      pages: { "https://www.acme.com.au/search?q=finance%20graduate": `<a href="${url}">Finance Graduate Program</a>` },
      ads: { [url]: { ok: true, ad: ad(url, "Finance Graduate Program") } },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Finance Graduate")], new Map(), d);
    assert.equal(outcomes[0]!.method, "careers_site");
  });

  it("d: finds the role in the employer's sitemap by its URL's words", async () => {
    const url = "https://www.acme.com.au/careers/job/Sydney/Data-Analyst-Intern_R42";
    const { d } = deps({
      sites: { Acme: site("https://www.acme.com.au") },
      sitemaps: { "https://www.acme.com.au": ["https://www.acme.com.au/about", url] },
      ads: { [url]: { ok: true, ad: ad(url, "Data Analyst Intern") } },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Data Analyst Intern")], new Map(), d);
    assert.equal(outcomes[0]!.method, "sitemap");
  });

  it("d: reads a careers host's sitemap, and a job site's only under the employer's own paths", async () => {
    const own = "https://careers.acme.com.au/job/Sydney-Data-Analyst-Intern/1/";
    const ours = "https://careers.pageuppeople.com/513/cw/en/job/7/finance-intern";
    const theirs = "https://careers.pageuppeople.com/999/cw/en/job/8/marketing-intern";
    const { d, calls } = deps({
      sites: {
        Acme: site("https://www.acme.com.au", {
          careerPages: ["https://careers.acme.com.au/"],
          links: [{ url: "https://careers.pageuppeople.com/513/cw/en/listing/", text: "Jobs" }],
        }),
      },
      sitemaps: { "https://careers.acme.com.au": [own], "https://careers.pageuppeople.com": [ours, theirs] },
      ads: {
        [own]: { ok: true, ad: ad(own, "Data Analyst Intern") },
        [ours]: { ok: true, ad: ad(ours, "Finance Intern") },
        [theirs]: { ok: true, ad: ad(theirs, "Marketing Intern") },
      },
    });
    const roles = [role("Acme", "Data Analyst Intern"), role("Acme", "Finance Intern"), role("Acme", "Marketing Intern")];
    const { outcomes } = await resolveRoles("list", roles, new Map(), d);
    assert.deepEqual(
      outcomes.map((o) => [o.role.title, o.method]),
      [
        ["Data Analyst Intern", "sitemap"],
        ["Finance Intern", "sitemap"],
        ["Marketing Intern", null],
      ],
    );
    assert.ok(!calls.verified.includes(theirs), "another client's ad on the job site is never checked");
  });

  it("d: checks the same title in the role's place before the employer's ads abroad", async () => {
    const abroad = ["santiago-chile", "london-united-kingdom", "tokyo-japan", "paris-france"].map(
      (place) => `https://careers.example-hotels.com/jobs/executive-office-intern-${place}`,
    );
    const here = "https://careers.example-hotels.com/jobs/executive-office-intern-melbourne-victoria-australia";
    const { d, calls } = deps({
      sites: { "Example Hotels": site("https://www.example-hotels.com", { careerPages: ["https://careers.example-hotels.com/"] }) },
      sitemaps: { "https://careers.example-hotels.com": [...abroad, here] },
      ads: { [here]: { ok: true, ad: ad(here, "Executive Office Intern") } },
    });
    const { outcomes } = await resolveRoles("list", [role("Example Hotels", "Executive Office Intern")], new Map(), d);
    assert.equal(outcomes[0]!.method, "sitemap");
    assert.deepEqual(calls.verified, [here]);
  });

  it("gives each ad to one role, the role whose title says more claiming its ad first", async () => {
    const murarrie = "https://careers.goodstart.org.au/job/MURARRIE%2C-BRISBANE-Administration-Assistant-QLD-4172/1/";
    const ashgrove = "https://careers.goodstart.org.au/job/ASHGROVE%2C-BRISBANE-Administration-Assistant-QLD-4060/2/";
    const { d } = deps({
      sites: { Goodstart: site("https://www.goodstart.org.au", { careerPages: ["https://careers.goodstart.org.au/"] }) },
      sitemaps: { "https://careers.goodstart.org.au": [murarrie, ashgrove] },
      ads: {
        [murarrie]: { ok: true, ad: ad(murarrie, "Administration Assistant") },
        [ashgrove]: { ok: true, ad: ad(ashgrove, "Administration Assistant") },
      },
    });
    const plain = role("Goodstart", "Administration Assistant", "Brisbane", "Queensland");
    const wrapped = role("Goodstart", "Murarrie, Brisbane Administration Assistant Qld 4172", "Brisbane", "Queensland");
    const { outcomes } = await resolveRoles("list", [plain, wrapped], new Map(), d);
    const urlOf = (r: ListRole) => outcomes.find((o) => o.role === r)!.applyUrl;
    assert.equal(urlOf(wrapped), murarrie);
    assert.equal(urlOf(plain), ashgrove);
  });

  it("leaves a role on its listing when the only ad that fits is another role's", async () => {
    const murarrie = "https://careers.goodstart.org.au/job/MURARRIE%2C-BRISBANE-Administration-Assistant-QLD-4172/1/";
    const { d } = deps({
      sites: { Goodstart: site("https://www.goodstart.org.au", { careerPages: ["https://careers.goodstart.org.au/"] }) },
      sitemaps: { "https://careers.goodstart.org.au": [murarrie] },
      ads: { [murarrie]: { ok: true, ad: ad(murarrie, "Administration Assistant") } },
    });
    const plain = role("Goodstart", "Administration Assistant", "Brisbane", "Queensland");
    const wrapped = role("Goodstart", "Murarrie, Brisbane Administration Assistant Qld 4172", "Brisbane", "Queensland");
    const { outcomes } = await resolveRoles("list", [plain, wrapped], new Map(), d);
    assert.equal(outcomes.find((o) => o.role === wrapped)!.applyUrl, murarrie);
    assert.equal(outcomes.find((o) => o.role === plain)!.status, "skipped");
  });

  it("d: searches a state body's job portal, even with no site of its own found", async () => {
    const url = "https://search.jobs.wa.gov.au/jobs/graduate-officer-perth";
    const { d } = deps({
      sitemaps: { "https://search.jobs.wa.gov.au": ["https://search.jobs.wa.gov.au/about", url] },
      ads: { [url]: { ok: true, ad: ad(url, "Graduate Officer") } },
    });
    const { outcomes } = await resolveRoles("list", [role("WA Government Jobs", "Graduate Officer")], new Map(), d);
    assert.equal(outcomes[0]!.method, "sitemap");
  });

  it("skips a role nothing finds, saying why, and keeps the closest rejection", async () => {
    const url = "https://www.acme.com.au/careers/marketing-intern";
    const { d } = deps({
      sites: { Acme: site("https://www.acme.com.au", { links: [{ url, text: "Marketing Intern" }] }) },
      ads: { [url]: { ok: false, reason: "the ad is in another state", transient: false, score: 0.95 } },
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Marketing Intern"), role("Nowhere Co", "Intern")], new Map(), d);
    const byCompany = new Map(outcomes.map((o) => [o.role.company, o]));
    assert.equal(byCompany.get("Acme")!.reason, "closest ad rejected: the ad is in another state");
    assert.equal(byCompany.get("Acme")!.score, 0.95);
    assert.equal(byCompany.get("Nowhere Co")!.reason, "no site or job board found for the employer");
  });

  it("checks a stored ad again: keeps it through a timeout, searches afresh when it's gone", async () => {
    const kept = "https://www.acme.com.au/careers/a";
    const gone = "https://www.acme.com.au/careers/b";
    const stored = new Map<string, StoredAd>([
      [role("Acme", "Analyst Intern").key, { ...ad(kept, "Analyst Intern"), method: "careers_site" }],
      [role("Acme", "Finance Intern").key, { ...ad(gone, "Finance Intern"), method: "sitemap" }],
    ]);
    const { d, calls } = deps({ ads: { [kept]: { ok: false, reason: "timed out after 20s", transient: true } } });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Analyst Intern"), role("Acme", "Finance Intern")], stored, d);
    const byTitle = new Map(outcomes.map((o) => [o.role.title, o]));
    assert.equal(byTitle.get("Analyst Intern")!.status, "resolved");
    assert.equal(byTitle.get("Analyst Intern")!.ad!.url, kept);
    assert.equal(byTitle.get("Finance Intern")!.status, "skipped");
    assert.deepEqual(calls.verified.sort(), [gone, kept].sort());
  });

  it("one employer's failure skips only its roles", async () => {
    const { d } = deps({
      failFor: "Broken Co",
      companies: [{ id: "c1", name: "Acme", job_board: "lever", company_board_id: "acme" }],
      jobs: [
        {
          id: "j1",
          company_id: "c1",
          board_job_id: "1",
          title: "Marketing Intern",
          city: "Sydney",
          state: "New South Wales",
          apply_url: "https://jobs.lever.co/acme/1",
        },
      ],
    });
    const { outcomes, errors } = await resolveRoles("list", [role("Broken Co", "Intern"), role("Acme", "Marketing Intern")], new Map(), d);
    assert.equal(outcomes.length, 2);
    assert.equal(outcomes.find((o) => o.role.company === "Acme")!.status, "resolved");
    assert.match(outcomes.find((o) => o.role.company === "Broken Co")!.reason!, /resolving failed: boom/);
    assert.equal(errors.length, 1);
  });

  it("never matches against the list's own jobs or another list", async () => {
    const { d } = deps({
      companies: [{ id: "list", name: "Acme", job_board: "github_list", company_board_id: "x/y" }],
      jobs: [
        {
          id: "j1",
          company_id: "list",
          board_job_id: "1",
          title: "Marketing Intern",
          city: "Sydney",
          state: "New South Wales",
          apply_url: "https://acme.com/1",
        },
      ],
    });
    const { outcomes } = await resolveRoles("list", [role("Acme", "Marketing Intern")], new Map(), d);
    assert.equal(outcomes[0]!.status, "skipped");
  });
});

describe("adJob and storedAd", () => {
  it("makes the list's job from the employer's ad only, with the role key and how it was found in raw_data", () => {
    const r = role("Acme", "Marketing Intern");
    const job = adJob(
      r,
      ad("https://www.acme.com.au/careers/1", "Marketing Intern - Summer", { employer: "Acme Pty Ltd" }),
      "careers_site",
    );
    assert.equal(job.boardJobId, r.key);
    assert.equal(job.title, "Marketing Intern - Summer");
    assert.equal(job.companyName, "Acme Pty Ltd");
    assert.equal(job.applyUrl, "https://www.acme.com.au/careers/1");
    assert.equal(job.country, "Australia");
    assert.equal(job.raw.method, "careers_site");
    assert.equal(job.raw.role_key, r.key);
    assert.equal(job.raw.description, "<p>The employer's own description.</p>");
    assert.deepEqual(storedAd(job.raw), {
      ...ad("https://www.acme.com.au/careers/1", "Marketing Intern - Summer", { employer: "Acme Pty Ltd" }),
      method: "careers_site",
    });
  });

  it("names the list's employer when the ad's hiring organisation is someone else (a recruiter)", () => {
    const job = adJob(
      role("Acme", "Marketing Intern"),
      ad("https://www.acme.com.au/1", "Marketing Intern", { employer: "Hays Recruitment" }),
      "sitemap",
    );
    assert.equal(job.companyName, "Acme");
  });

  it("is the same job as the role as listed, so the ad replaces it in place when found", () => {
    const listed = role("Acme", "Marketing Intern");
    const found = adJob(listed, ad("https://acme.com.au/1", "Marketing Intern"), "sitemap");
    assert.equal(found.boardJobId, listedJob(listed).boardJobId);
    assert.equal(found.sharedId, listedJob(listed).sharedId);
    assert.notEqual(
      found.sharedId,
      adJob(role("Acme", "Finance Intern"), ad("https://acme.com.au/2", "Finance Intern"), "sitemap").sharedId,
    );
  });

  it("reads back nothing from a job that wasn't made from an ad", () => {
    assert.equal(storedAd({ source: "board" }), null);
    assert.equal(storedAd({ source: "employer_ad", url: "https://x", title: "t", method: "our_data" }), null);
  });
});

describe("urlWords", () => {
  it("turns a URL's path into words", () => {
    assert.equal(urlWords("https://x.com/job/Sydney/Graduate-Analyst_R123"), "job sydney graduate analyst r123");
    assert.equal(urlWords("not a url"), "");
  });

  it("slugWords: the path segment that names the job", () => {
    assert.equal(slugWords("https://careers.pageuppeople.com/513/cw/en/job/7/finance-intern"), "finance intern");
    assert.equal(slugWords("https://jobs.acme.com/job/Sydney-Data-Analyst-Intern/1371/"), "sydney data analyst intern");
    assert.equal(slugWords("https://iworkfor.nsw.gov.au/job/intern-aboriginal-outcomes-611278"), "intern aboriginal outcomes");
    assert.equal(slugWords("https://x.com/careers/123"), "careers 123");
  });
});

describe("resolveRoles checkpoint", () => {
  it("resumes an employer a stopped run finished, and records each one it resolves", async () => {
    const saved: string[] = [];
    const done = role("Acme", "Data Analyst Intern");
    const { d, calls } = deps({ sites: {} });
    const prior = { role: done, status: "skipped", method: null, reason: "x", score: null, jobId: null, applyUrl: null, ad: null };
    const checkpoint = {
      done: (employer: string) => (employer === "acme" ? [prior as never] : null),
      save: (employer: string) => void saved.push(employer),
    };
    const { outcomes } = await resolveRoles("list", [done, role("Globex", "Engineer")], new Map(), { ...d, checkpoint });
    assert.equal(outcomes.length, 2);
    assert.equal(
      outcomes.find((o) => o.role === done),
      prior as never,
    );
    assert.deepEqual(saved, ["globex"]);
    assert.ok(calls.verified.length === 0);
  });

  it("starts the employers with the most roles first", async () => {
    const order: string[] = [];
    const { d } = deps({});
    const findSite = async (employer: string) => (order.push(employer), null);
    await resolveRoles("list", [role("Small", "A"), role("Big", "A"), role("Big", "B")], new Map(), { ...d, findSite }, 1);
    assert.deepEqual(order, ["Big", "Small"]);
  });
});
