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

function serveList(roles: { company: string; role: string; location: string }[]): void {
  const body = JSON.stringify({ count: roles.length, jobs: Object.fromEntries(roles.map((r, i) => [String(i), r])) });
  globalThis.fetch = (async (url: string) =>
    String(url).endsWith("/data/active.json") ? new Response(body) : new Response("", { status: 404 })) as typeof fetch;
}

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

describe("fetchListJobs", () => {
  it("returns the ads found on employers' sites as the list's jobs, with their metadata", async () => {
    serveList([{ company: "Acme", role: "Marketing Intern", location: "Sydney" }]);
    const run = await fetchListJobs(REPO, "list", deps, async () => new Map());
    assert.ok(run.result.ok);
    const [job] = run.result.jobs;
    assert.equal(job!.applyUrl, AD_URL);
    assert.equal(job!.companyName, "Acme");
    assert.equal(job!.metadata.employmentType, "internship");
    assert.equal(job!.metadata.postedAt?.slice(0, 10), "2026-11-30");
    assert.equal(summarise(run.outcomes), "careers_site 1");
  });

  it("fails, closing nothing, when GitHub can't be read", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as typeof fetch;
    const run = await fetchListJobs(REPO, "list", deps, async () => new Map());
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
    const run = await fetchListJobs(REPO, "list", deps, async () => held);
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
