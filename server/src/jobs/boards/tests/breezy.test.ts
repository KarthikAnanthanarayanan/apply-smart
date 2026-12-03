import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { fetchDescription, fetchJobs } from "../breezy.js";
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

const place = (city: string, country: [string, string], extra: Record<string, unknown> = {}) => ({
  city,
  country: { name: country[0], id: country[1] },
  is_remote: false,
  name: `${city}, ${country[1]}`,
  ...extra,
});
const job = (extra: Record<string, unknown> = {}) => ({
  id: "02d1eeef3ada",
  name: "Registered Nurse",
  url: "https://acme.breezy.hr/p/02d1eeef3ada-registered-nurse",
  published_date: "2026-11-12T08:32:19.409Z",
  company: { name: "Acme Care", friendly_id: "acme" },
  location: place("Brisbane", ["Australia", "AU"], { state: { name: "Queensland", id: "QLD" } }),
  locations: [place("Brisbane", ["Australia", "AU"], { state: { name: "Queensland", id: "QLD" } })],
  ...extra,
});

describe("breezy fetchJobs", () => {
  it("reads a job's place, link, date and the company's name", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      return json([job()]);
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(requested, ["https://acme.breezy.hr/json"]);
    const [j] = res.jobs;
    assert.deepEqual(
      [j!.boardJobId, j!.city, j!.state, j!.country, j!.metadata.workMode === "remote"],
      ["02d1eeef3ada", "Brisbane", "Queensland", "Australia", false],
    );
    assert.equal(j!.updatedAt, "2026-11-12T08:32:19.409Z");
    assert.equal(j!.applyUrl, "https://acme.breezy.hr/p/02d1eeef3ada-registered-nurse");
    assert.equal(res.companyName, "Acme Care");
  });

  it("places a job abroad outside Australia, and a job remote only when every place is", async () => {
    globalThis.fetch = (async () =>
      json([
        job({ id: "1", locations: [place("Bradford", ["United Kingdom", "GB"])] }),
        job({ id: "2", locations: [place("Sydney", ["Australia", "AU"], { is_remote: true })] }),
      ])) as typeof fetch;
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

  it("treats a 403 as no board, once, not as rate limiting", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("forbidden", { status: 403 });
    }) as typeof fetch;
    const res = await fetchJobs("nobody");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /board not found \(403\)/);
    assert.equal(calls, 1);
  });

  it("treats a redirect to Breezy's own site as no board", async () => {
    globalThis.fetch = (async () => new Response("<html></html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
    const res = await fetchJobs("app");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /board not found/);
  });
});

describe("breezy fetchDescription", () => {
  it("reads the description from the job page's JobPosting", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      return new Response(
        `<script type="application/ld+json">{"@type":"WebSite","name":"x"}</script>` +
          `<script type="application/ld+json">{"@type":"JobPosting","title":"Nurse","description":"<p>Care for patients</p>"}</script>`,
        { headers: { "content-type": "text/html" } },
      );
    }) as typeof fetch;
    assert.deepEqual(await fetchDescription("acme", "02d1eeef3ada"), { ok: true, description: "<p>Care for patients</p>" });
    assert.deepEqual(requested, ["https://acme.breezy.hr/p/02d1eeef3ada"]);
  });

  it("says a job that's gone isn't found", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const res = await fetchDescription("acme", "gone");
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /not found/);
  });
});
