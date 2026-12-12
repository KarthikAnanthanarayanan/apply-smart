import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchDescription, fetchJobs } from "../smartrecruiters.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
before(() => (settings.syncStartIntervalMs = 0));
after(() => (settings.syncStartIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const posting = (id: number, extra: Record<string, unknown> = {}) => ({
  id: String(id),
  name: "Farm Manager",
  company: { identifier: "AuroraDairies", name: "Aurora Dairies Management" },
  releasedDate: "2026-11-16T22:24:02.346Z",
  location: { city: "Deloraine", region: "TAS", country: "au", remote: false, fullLocation: "Deloraine, TAS, Australia" },
  ...extra,
});

describe("smartrecruiters fetchJobs", () => {
  it("pages through a company's Australian postings 100 at a time", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      const offset = Number(new URL(String(url)).searchParams.get("offset"));
      const count = offset === 0 ? 100 : 30;
      return json({ offset, limit: 100, totalFound: 130, content: Array.from({ length: count }, (_, i) => posting(offset + i)) });
    }) as typeof fetch;
    const res = await fetchJobs("auroradairies");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 130);
    assert.deepEqual(requested, [
      "https://api.smartrecruiters.com/v1/companies/auroradairies/postings?country=au&limit=100&offset=0",
      "https://api.smartrecruiters.com/v1/companies/auroradairies/postings?country=au&limit=100&offset=100",
    ]);
  });

  it("reads a posting's place, date, link and the company's name", async () => {
    globalThis.fetch = (async () => json({ totalFound: 1, content: [posting(6000000001580775)] })) as typeof fetch;
    const res = await fetchJobs("auroradairies");
    assert.ok(res.ok);
    const [j] = res.jobs;
    assert.deepEqual([j!.city, j!.state, j!.country, j!.metadata.workMode === "remote"], ["Deloraine", "Tasmania", "Australia", false]);
    assert.equal(j!.updatedAt, "2026-11-16T22:24:02.346Z");
    assert.equal(j!.applyUrl, "https://jobs.smartrecruiters.com/AuroraDairies/6000000001580775");
    assert.equal(res.companyName, "Aurora Dairies Management");
  });

  it("leaves out a posting that isn't public", async () => {
    globalThis.fetch = (async () =>
      json({ totalFound: 2, content: [posting(1, { visibility: "INTERNAL" }), posting(2, { visibility: "PUBLIC" })] })) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.boardJobId),
      ["2"],
    );
  });

  it("finds no jobs for a company that isn't a customer", async () => {
    globalThis.fetch = (async () => json({ offset: 0, limit: 100, totalFound: 0, content: [] })) as typeof fetch;
    assert.deepEqual(await fetchJobs("nobody"), { ok: true, jobs: [] });
  });
});

describe("smartrecruiters fetchDescription", () => {
  it("joins the ad's sections under their titles, leaving out the company's blurb", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      return json({
        visibility: "PUBLIC",
        jobAd: {
          sections: {
            companyDescription: { title: "Company Description", text: "<p>We make milk.</p>" },
            jobDescription: { title: "Job Description", text: "<p>Run the farm.</p>" },
            qualifications: { title: "Qualifications", text: "" },
            additionalInformation: { title: "Additional Information", text: "<p>Housing provided.</p>" },
          },
        },
      });
    }) as typeof fetch;
    assert.deepEqual(await fetchDescription("auroradairies", "123"), {
      ok: true,
      description: "<h3>Job Description</h3><p>Run the farm.</p>\n<h3>Additional Information</h3><p>Housing provided.</p>",
    });
    assert.deepEqual(requested, ["https://api.smartrecruiters.com/v1/companies/auroradairies/postings/123"]);
  });

  it("says a posting that's gone isn't found", async () => {
    globalThis.fetch = (async () => json({ message: "not found" }, 404)) as typeof fetch;
    const res = await fetchDescription("auroradairies", "gone");
    assert.equal(res.ok, false);
  });
});

describe("smartrecruiters page cap", () => {
  it("fails a board with more postings than it reads, rather than closing the ones past the cap", async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      return json({ totalFound: 1_000_000, content: Array.from({ length: 100 }, (_, i) => ({ id: `${requests}-${i}`, name: "Nurse" })) });
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.deepEqual(res, { ok: false, reason: "more than 10000 jobs" });
    assert.equal(requests, 100);
  });
});
