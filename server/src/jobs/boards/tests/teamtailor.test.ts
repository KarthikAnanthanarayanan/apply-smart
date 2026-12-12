import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../teamtailor.js";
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
});

describe("teamtailor page cap", () => {
  it("fails a feed whose next_url never ends, rather than closing the jobs past the cap", async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      return json({ items: [item(String(requests))], next_url: `https://acme.teamtailor.com/jobs.json?page=${requests + 1}` });
    }) as typeof fetch;
    assert.deepEqual(await fetchJobs("acme"), { ok: false, reason: "more than 100 pages" });
    assert.equal(requests, 100);
  });
});
