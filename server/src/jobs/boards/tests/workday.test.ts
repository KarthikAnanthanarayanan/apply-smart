import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { knownBoard } from "../shared/http.js";
import { fetchJobs, pathPlace } from "../workday.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.boardPageIntervalMs;
before(() => (settings.boardPageIntervalMs = 0));
after(() => (settings.boardPageIntervalMs = pageInterval));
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

// The sharedId fetchJobs gives a posting at each path.
async function sharedIds(host: string, paths: string[]): Promise<(string | null | undefined)[]> {
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response("", { status: 404 }); // the site page, for its name
    return json({ total: paths.length, facets: [], jobPostings: paths.map((externalPath) => ({ title: "Nurse", externalPath })) });
  }) as typeof fetch;
  const res = await fetchJobs(`${host}.wd3/careers`);
  assert.ok(res.ok);
  return res.jobs.map((job) => job.sharedId);
}

describe("workday requisition ids", () => {
  it("reads a long, hostile path quickly", async () => {
    const started = performance.now();
    const ids = await sharedIds("h", [`/job/x_${"1-".repeat(50_000)}!`, `/job/x_${"a1".repeat(50_000)}-!`]);
    assert.deepEqual(ids, [null, null]);
    assert.ok(performance.now() - started < 1_000, `took ${performance.now() - started}ms`);
    assert.deepEqual(await sharedIds("h", [`/job/${"Sydney-".repeat(5_000)}/Nurse_JR-123`]), ["workday:h:JR-123"]);
  });

  it("gives copies of one requisition the same id, keeps one that is only a prefix and a number, and gives none without one", async () => {
    assert.deepEqual(
      await sharedIds("kiongroup", ["/job/Belrose/Trade-Assistant_JR-0099033", "/job/Belrose/Trade-Assistant_JR-0099033-1"]),
      ["workday:kiongroup:JR-0099033", "workday:kiongroup:JR-0099033"],
    );
    assert.deepEqual(await sharedIds("acme", ["/job/Minto/Carer_JR8747", "/job/Sydney/Engineer_R-12", "/job/Sydney/Engineer"]), [
      "workday:acme:JR8747",
      "workday:acme:R-12",
      null,
    ]);
  });
});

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

  it("uses state names when the site lists several Australian states", async () => {
    // Torrens University: only state names and campus names ("Campus Brisbane").
    const applied = serve(["South Australia", "New South Wales", "Victoria"], [{ locationsText: "Campus Brisbane" }]);
    const res = await fetchJobs("strayer.wd1/ANZ_TUA_External1");
    assert.ok(res.ok);
    assert.deepEqual(applied[1], { locationRegionStateProvince: ["s0", "s1", "s2"] });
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
      const known = await knownBoard.run(new Set([fresh.jobs[0]!.boardJobId]), () => fetchJobs("acme.wd3/careers"));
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

describe("workday jobs outside Australia under a look-alike location facet", () => {
  function serveSite(
    locations: string[],
    postings: { locationsText: string; externalPath: string }[],
    countries: Record<string, string>,
  ): string[] {
    const details: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") {
        const path = new URL(url).pathname.replace(/^\/wday\/cxs\/[^/]+\/[^/]+/, "");
        if (!(path in countries)) return new Response("", { status: 404 });
        details.push(path);
        return json({ jobPostingInfo: { jobDescription: `<p>${path}</p>`, country: { descriptor: countries[path] } } });
      }
      const filtered = Object.keys(JSON.parse(String(init.body)).appliedFacets).length > 0;
      return json({
        total: filtered ? postings.length : 1,
        facets: [{ facetParameter: "locations", values: locations.map((descriptor, i) => ({ descriptor, id: `l${i}` })) }],
        jobPostings: (filtered ? postings : postings.slice(0, 1)).map((p) => ({ title: "Banker", postedOn: "Posted Today", ...p })),
      });
    }) as typeof fetch;
    return details;
  }

  it("drops a job its detail places in another country (Bank of America's Melbourne, Florida)", async () => {
    const details = serveSite(
      ["Charlotte", "New York, NY", "Dallas, TX", "Melbourne", "Montville"],
      [{ locationsText: "Melbourne", externalPath: "/job/Melbourne/Relationship-Banker_1" }],
      { "/job/Melbourne/Relationship-Banker_1": "United States of America" },
    );
    const res = await fetchJobs("ghr.wd1/us-emplsv");
    assert.ok(res.ok);
    assert.deepEqual(details, ["/job/Melbourne/Relationship-Banker_1"]);
    assert.deepEqual(res.jobs, []);
  });

  it("keeps a job its detail places in Australia, with the detail's description", async () => {
    serveSite(["Vancouver", "Toronto", "Dublin", "Sydney"], [{ locationsText: "Sydney", externalPath: "/job/Sydney/Engineer_1" }], {
      "/job/Sydney/Engineer_1": "Australia",
    });
    const res = await fetchJobs("clio.wd3/ClioCareerSite");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, "Australia");
    assert.equal(res.jobs[0]!.raw.description, "<p>/job/Sydney/Engineer_1</p>");
  });

  it("checks no detail for a job the sync already stored", async () => {
    const details = serveSite(
      ["Charlotte", "New York, NY", "Dallas, TX", "Melbourne", "Montville"],
      [{ locationsText: "Melbourne", externalPath: "/job/Melbourne/Relationship-Banker_1" }],
      { "/job/Melbourne/Relationship-Banker_1": "Australia" },
    );
    const known = new Set(["/job/Melbourne/Relationship-Banker_1"]);
    const res = await knownBoard.run(known, () => fetchJobs("ghr.wd1/us-emplsv"));
    assert.ok(res.ok);
    assert.deepEqual(details, []);
    assert.equal(res.jobs.length, 1);
  });

  it("checks no detail for a job that names Australia, or on a mostly Australian site", async () => {
    let details = serveSite(
      ["Charlotte", "New York, NY", "Sydney, Australia"],
      [{ locationsText: "Sydney, Australia", externalPath: "/job/Sydney-Australia/Engineer_1" }],
      {},
    );
    let res = await fetchJobs("acme.wd1/External");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, "Australia");
    assert.deepEqual(details, []);

    details = serveSite(
      ["Angle Vale", "Albany Creek", "Artarmon", "Charlotte"],
      [{ locationsText: "Angle Vale", externalPath: "/job/Angle-Vale/Groomer_1" }],
      {},
    );
    res = await fetchJobs("petstock.wd105/Petstock");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.city, "Angle Vale");
    assert.deepEqual(details, []);
  });
});

describe("workday jobs listed in more places than any one country has", () => {
  it("are placed by their primary location only, not by the Australian facet", async () => {
    globalThis.fetch = (async (_: string, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response("", { status: 404 });
      return json({
        total: 2,
        facets: [{ facetParameter: "locationCountry", values: [{ descriptor: "Australia", id: "au" }] }],
        jobPostings: [
          {
            title: "Quality Leader",
            externalPath: "/job/Wemding/Quality-Leader_REQ1",
            locationsText: "216 Locations",
            postedOn: "Posted Today",
          },
          { title: "Groomer", externalPath: "/job/Angle-Vale/Groomer_JR2", locationsText: "60 Locations", postedOn: "Posted Today" },
        ],
      });
    }) as typeof fetch;
    const res = await fetchJobs("valeo.wd3/valeo_jobs");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((job) => job.country),
      [null, "Australia"],
    );
  });
});
