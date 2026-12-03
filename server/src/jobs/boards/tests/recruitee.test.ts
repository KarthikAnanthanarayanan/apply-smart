import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../recruitee.js";
import { pacing } from "../shared/names.js";

const realFetch = globalThis.fetch;
before(() => {
  pacing.wait = async () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const offer = (extra: Record<string, unknown> = {}) => ({
  id: 2821049,
  title: "Registered Nurse",
  status: "published",
  company_name: "Acme Health",
  city: "Sydney",
  state_name: "New South Wales",
  country: "Australia",
  locations: [{ city: "Sydney", state: "New South Wales", country: "Australia", postal_code: "2000" }],
  remote: false,
  careers_url: "https://acme.recruitee.com/o/registered-nurse",
  description: "<p>Care for patients.</p>",
  requirements: "<ul><li>AHPRA registration</li></ul>",
  created_at: "2026-11-09 15:03:06 UTC",
  published_at: "2026-11-09 15:11:23 UTC",
  updated_at: "2026-11-10 10:46:59 UTC",
  ...extra,
});

function serve(offers: unknown[]): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    return json({ offers });
  }) as typeof fetch;
  return requested;
}

describe("recruitee fetchJobs", () => {
  it("reads a published offer: its place, link, date and both parts of its ad", async () => {
    const requested = serve([offer()]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(requested, ["https://acme.recruitee.com/api/offers/"]);
    const [job] = res.jobs;
    assert.equal(job!.boardJobId, "2821049");
    assert.equal(job!.city, "Sydney");
    assert.equal(job!.state, "New South Wales");
    assert.equal(job!.country, "Australia");
    assert.equal(job!.applyUrl, "https://acme.recruitee.com/o/registered-nurse");
    assert.equal(job!.updatedAt, "2026-11-10T10:46:59.000Z");
    assert.equal(job!.raw.description, "<p>Care for patients.</p>\n<ul><li>AHPRA registration</li></ul>");
    assert.equal(res.companyName, "Acme Health");
  });

  it("skips offers that aren't published, and places a job abroad outside Australia", async () => {
    serve([
      offer({ id: 1, status: "draft" }),
      offer({ id: 2, locations: [{ city: "Warszawa", state: "Mazowieckie", country: "Poland" }] }),
    ]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => [j.boardJobId, j.country]),
      [["2", null]],
    );
  });

  it("uses the offer's own place when it lists no locations, and reads remote", async () => {
    serve([offer({ locations: [], city: "Melbourne", state_name: "Victoria", remote: true })]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual([res.jobs[0]!.city, res.jobs[0]!.state, res.jobs[0]!.metadata.workMode === "remote"], ["Melbourne", "Victoria", true]);
  });

  it("says a company that isn't a customer isn't found, and one with no jobs has none", async () => {
    globalThis.fetch = (async () => json({ error: "Not Found" }, 404)) as typeof fetch;
    const missing = await fetchJobs("nobody");
    assert.equal(missing.ok, false);
    assert.match(missing.ok ? "" : missing.reason, /not found/);
    serve([]);
    assert.deepEqual(await fetchJobs("acme"), { ok: true, jobs: [] });
  });

  it("refuses a response that isn't a list of offers", async () => {
    globalThis.fetch = (async () => json({ jobs: [] })) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.equal(res.ok, false);
  });
});
