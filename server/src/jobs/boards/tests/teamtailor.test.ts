import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchJobs } from "../teamtailor.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const item = (id: string) => ({
  id,
  title: "Nurse",
  _jobposting: { jobLocation: { address: { addressLocality: "Sydney", addressCountry: "AU" } } },
});

describe("teamtailor fetchJobs", () => {
  it("doesn't follow a next_url to another host, port or scheme", async () => {
    for (const next of [
      "https://attacker.example/jobs.json",
      "https://acme.teamtailor.com@attacker.example/jobs.json",
      "https://acme.teamtailor.com:8443/jobs.json",
      "http://acme.teamtailor.com/jobs.json?page=2",
    ]) {
      const requested: string[] = [];
      globalThis.fetch = (async (url: string) => {
        requested.push(String(url));
        return json({ items: [item("1")], next_url: next });
      }) as typeof fetch;
      const res = await fetchJobs("acme");
      assert.equal(res.ok, false, next);
      assert.deepEqual(requested, ["https://acme.teamtailor.com/jobs.json"]);
    }
  });

  it("retries a page that's rate limited instead of losing the board", { timeout: 10_000 }, async () => {
    let calls = 0;
    globalThis.fetch = (async (url: string) => {
      if (!String(url).endsWith("/jobs.json")) return new Response("", { status: 404 }); // the careers page, for its name
      calls++;
      return calls === 1 ? json({}, 429) : json({ items: [item("1")] });
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 1);
    assert.equal(calls, 2);
  });
});
