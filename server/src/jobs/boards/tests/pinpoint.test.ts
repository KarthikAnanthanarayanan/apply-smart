import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../pinpoint.js";
import { filterJobs } from "../../ingest/ingestJobs.js";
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

const posting = (extra: Record<string, unknown> = {}) => ({
  id: "583795",
  title: "ServiceNow Developer",
  url: "https://acme.pinpointhq.com/en/postings/ea5476ed",
  workplace_type: "onsite",
  location: { city: "Sydney", name: "Sydney", province: "New South Wales", postal_code: "2000" },
  description: "<p>Build things.</p>",
  key_responsibilities_header: "What you'll do",
  key_responsibilities: "<ul><li>Ship</li></ul>",
  skills_knowledge_expertise_header: "What you'll need",
  skills_knowledge_expertise: "<ul><li>JavaScript</li></ul>",
  benefits_header: "Benefits",
  benefits: "",
  ...extra,
});

function serve(data: unknown[]): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    return String(url).endsWith("/postings.json") ? json({ data }) : new Response("", { status: 404 });
  }) as typeof fetch;
  return requested;
}

describe("pinpoint fetchJobs", () => {
  it("reads a posting's place and link, and its ad's sections under their headings", async () => {
    const requested = serve([posting()]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(requested[0], "https://acme.pinpointhq.com/postings.json");
    const [j] = res.jobs;
    assert.deepEqual(
      [j!.boardJobId, j!.city, j!.state, j!.country, j!.metadata.workMode === "remote"],
      ["583795", "Sydney", "New South Wales", "Australia", false],
    );
    assert.equal(j!.applyUrl, "https://acme.pinpointhq.com/en/postings/ea5476ed");
    assert.equal(
      j!.raw.description,
      "<p>Build things.</p>\n<h3>What you'll do</h3><ul><li>Ship</li></ul>\n<h3>What you'll need</h3><ul><li>JavaScript</li></ul>",
    );
  });

  it("gives no date, so a job is dated when first stored and keeps that date", async () => {
    serve([posting()]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.updatedAt, null);
    const now = Date.parse("2026-12-03T00:00:00Z");
    const firstStored = "2026-11-01T00:00:00.000Z";
    assert.equal(filterJobs("c", res.jobs, now, new Map([["583795", firstStored]]))[0]!.last_updated, firstStored);
    assert.equal(filterJobs("c", res.jobs, now)[0]!.last_updated, new Date(now).toISOString());
  });

  it("places a job abroad outside Australia and reads remote", async () => {
    serve([
      posting({ id: "1", location: { city: "Leeds ", name: "Leeds", province: "United Kingdom" } }),
      posting({ id: "2", workplace_type: "remote" }),
    ]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => [j.boardJobId, j.country, j.metadata.workMode === "remote"]),
      [
        ["1", null, false],
        ["2", "Australia", true],
      ],
    );
  });

  it("says a company that isn't a customer isn't found", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const res = await fetchJobs("nobody");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /not found/);
  });
});
