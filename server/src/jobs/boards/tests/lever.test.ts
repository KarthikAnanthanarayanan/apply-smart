import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../lever.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.boardPageIntervalMs;
before(() => (settings.boardPageIntervalMs = 0));
after(() => (settings.boardPageIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const posting = (id: number) => ({ id: String(id), text: "Nurse", country: "AU", categories: { location: "Sydney" } });

describe("lever fetchJobs", () => {
  it("reads a big board a page at a time, keeping a posting that moved between pages once", { timeout: 10_000 }, async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      if (!url.startsWith("https://api.lever.co/")) return new Response("", { status: 404 }); // the board's name
      requested.push(new URL(url).search);
      const skip = Number(new URL(url).searchParams.get("skip"));
      // A full first page, then a short one that repeats the first page's last posting.
      return json(skip === 0 ? Array.from({ length: 100 }, (_, i) => posting(i)) : [posting(99), posting(100)]);
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 101);
    assert.deepEqual(requested, ["?mode=json&skip=0&limit=100", "?mode=json&skip=100&limit=100"]);
  });

  it("reads an EU board from Lever's EU instance", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      if (url.startsWith("https://api.eu.lever.co/v0/postings/innogames?"))
        return json([{ ...posting(1), hostedUrl: "https://jobs.eu.lever.co/innogames/1" }]);
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const res = await fetchJobs("eu/innogames");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.boardJobId),
      ["1"],
    );
    assert.ok(
      requested.every((url) => new URL(url).hostname.includes(".eu.")),
      requested.join(", "),
    );
  });
});

describe("lever page cap", () => {
  it("fails a board with more postings than it reads, rather than closing the ones past the cap", async () => {
    let requests = 0;
    globalThis.fetch = (async (url: string) => {
      if (!url.startsWith("https://api.lever.co/")) return new Response("", { status: 404 });
      requests++;
      return json(Array.from({ length: 100 }, (_, i) => posting(requests * 100 + i)));
    }) as typeof fetch;
    assert.deepEqual(await fetchJobs("acme"), { ok: false, reason: "more than 10000 jobs" });
    assert.equal(requests, 100);
  });
});
