import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs, pathPlace } from "../workday.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
before(() => (settings.syncStartIntervalMs = 0));
after(() => (settings.syncStartIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

// Serves the first page (with facets) and a filtered page, recording the facets each request applied.
function serve(stateFacets: string[], filtered: { locationsText: string }[]): Record<string, string[]>[] {
  const applied: Record<string, string[]>[] = [];
  const facets = [
    {
      facetParameter: "locationRegionStateProvince",
      values: stateFacets.map((descriptor, i) => ({ descriptor, id: `s${i}` })),
    },
  ];
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    applied.push(body.appliedFacets);
    const postings = Object.keys(body.appliedFacets).length === 0 ? [{ locationsText: "2 Locations" }] : filtered;
    return json({
      total: postings.length,
      facets,
      jobPostings: postings.map((p, i) => ({ title: `Job ${i}`, externalPath: `/job/${i}`, postedOn: "Posted Today", ...p })),
    });
  }) as typeof fetch;
  return applied;
}

describe("workday Australian facet", () => {
  it("ignores a lone state name: Victoria may be Victoria, Texas", async () => {
    const applied = serve(["Victoria", "Texas"], []);
    const res = await fetchJobs("tamus.wd1/External");
    assert.ok(res.ok);
    assert.deepEqual(applied, [{}]); // no filtered request
    assert.ok(res.jobs.every((job) => job.country === null));
  });

  it("ignores site names when the country facet has no Australia", async () => {
    // Petco: "0257 - Spokane East, WA" is a store in Washington.
    const applied: Record<string, string[]>[] = [];
    globalThis.fetch = (async (_: string, init?: RequestInit) => {
      applied.push(JSON.parse(String(init!.body)).appliedFacets);
      return json({
        total: 1,
        facets: [
          { facetParameter: "locationCountry", values: [{ descriptor: "United States of America", id: "us" }] },
          { facetParameter: "locations", values: [{ descriptor: "0257 - Spokane East, WA", id: "s0" }] },
        ],
        jobPostings: [{ title: "Groomer", externalPath: "/job/x_R1", postedOn: "Posted Today", locationsText: "2 Locations" }],
      });
    }) as typeof fetch;
    const res = await fetchJobs("petco.wd504/External");
    assert.ok(res.ok);
    assert.deepEqual(applied, [{}]);
    assert.ok(res.jobs.every((job) => job.country === null));
  });

  it("saves nothing from a site whose location facets have no Australia", async () => {
    // Pret: "Aldgate" is a shop in London, and a small town in South Australia.
    globalThis.fetch = (async () =>
      json({
        total: 1,
        facets: [
          {
            facetParameter: "locationMainGroup",
            values: [{ facetParameter: "locationCountry", values: [{ descriptor: "United Kingdom", id: "uk" }] }],
          },
        ],
        jobPostings: [
          { title: "Team Member", externalPath: "/job/Aldgate/Team-Member_JR1398", postedOn: "Posted Today", locationsText: "Aldgate" },
        ],
      })) as typeof fetch;
    const res = await fetchJobs("pret.wd3/PretCareers");
    assert.ok(res.ok);
    assert.deepEqual(res.jobs, []);
  });

  it("filters by the location values that name Australia", async () => {
    const applied = serve(["South Australia", "New South Wales", "Victoria"], [{ locationsText: "Campus Brisbane" }]);
    const res = await fetchJobs("strayer.wd1/ANZ_TUA_External1");
    assert.ok(res.ok);
    assert.deepEqual(applied[1], { locationRegionStateProvince: ["s0", "s1"] });
    assert.equal(res.jobs[0]!.country, "Australia");
  });
});

describe("workday pathPlace", () => {
  it("reads the place from a posting's path", () => {
    assert.equal(pathPlace("/job/Melbourne/Nurse_JR1"), "Melbourne");
    assert.equal(pathPlace("/job/Sydney-NSW-Australia/Nurse_JR1"), "Sydney NSW Australia");
    assert.equal(pathPlace("/job/Melbourne---Australia/Nurse_JR1"), "Melbourne - Australia");
    assert.equal(pathPlace("/job/Australia---Sydney/Nurse_JR1"), "Australia - Sydney");
    assert.equal(pathPlace("/Nurse_JR1"), null);
  });

  it("places a job whose text only counts its locations", async () => {
    globalThis.fetch = (async () =>
      json({
        total: 1,
        facets: [],
        jobPostings: [{ title: "Nurse", externalPath: "/job/Canberra/Nurse_JR1", locationsText: "2 Locations", postedOn: "Posted Today" }],
      })) as typeof fetch;
    const res = await fetchJobs("acme.wd3/careers");
    assert.ok(res.ok);
    assert.deepEqual([res.jobs[0]!.city, res.jobs[0]!.state], ["Canberra", "Australian Capital Territory"]);
  });
});

describe("workday dates", () => {
  it("gives a job the same date on every night's fetch", async () => {
    const dates: (string | null)[] = [];
    for (const [now, postedOn] of [
      ["2026-11-30T02:00:00Z", "Posted 3 Days Ago"],
      ["2026-12-01T15:30:00Z", "Posted 4 Days Ago"],
    ] as const) {
      globalThis.fetch = (async () =>
        json({ total: 1, facets: [], jobPostings: [{ title: "Nurse", externalPath: "/job/Sydney/Nurse_JR1", postedOn }] })) as typeof fetch;
      const realNow = Date.now;
      Date.now = () => Date.parse(now);
      try {
        const res = await fetchJobs("acme.wd3/careers");
        assert.ok(res.ok);
        dates.push(res.jobs[0]!.updatedAt);
      } finally {
        Date.now = realNow;
      }
    }
    assert.deepEqual(dates, ["2026-11-27T00:00:00.000Z", "2026-11-27T00:00:00.000Z"]);
  });

  it("dates a new 30+ days old job 31 days back, and leaves an already stored one's date as stored (null)", async () => {
    globalThis.fetch = (async () =>
      json({
        total: 1,
        facets: [],
        jobPostings: [{ title: "Nurse", externalPath: "/job/Sydney/Nurse_JR1", postedOn: "Posted 30+ Days Ago" }],
      })) as typeof fetch;
    const realNow = Date.now;
    Date.now = () => Date.parse("2026-12-11T05:00:00Z");
    try {
      const fresh = await fetchJobs("acme.wd3/careers");
      assert.ok(fresh.ok);
      assert.equal(fresh.jobs[0]!.updatedAt, "2026-11-10T00:00:00.000Z");
      const known = await fetchJobs("acme.wd3/careers", new Set([fresh.jobs[0]!.boardJobId]));
      assert.ok(known.ok);
      assert.equal(known.jobs[0]!.updatedAt, null);
    } finally {
      Date.now = realNow;
    }
  });

  it("stores the posting without its relative postedOn text, which changes every night", async () => {
    globalThis.fetch = (async () =>
      json({
        total: 1,
        facets: [],
        jobPostings: [{ title: "Nurse", externalPath: "/job/Sydney/Nurse_JR1", postedOn: "Posted Today" }],
      })) as typeof fetch;
    const res = await fetchJobs("acme.wd3/careers");
    assert.ok(res.ok);
    assert.equal("postedOn" in res.jobs[0]!.raw, false);
    assert.equal(res.jobs[0]!.raw.title, "Nurse");
  });
});

describe("workday paging", () => {
  it("stops at Workday's 2,000 postings when a tenant claims far more and repeats its pages", async () => {
    let requests = 0;
    globalThis.fetch = (async (_: string, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response("", { status: 404 }); // the site page, for its name
      requests++;
      return json({ total: 1_000_000_000, facets: [], jobPostings: [{ title: "Nurse", externalPath: "/job/Sydney/Nurse_JR1" }] });
    }) as typeof fetch;
    const res = await fetchJobs("acme.wd3/careers");
    assert.ok(res.ok);
    assert.equal(requests, 100);
  });
});
