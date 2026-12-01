import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchJobs } from "../index.js";
import type { JobBoard } from "../shared/http.js";

const BOARDS: [JobBoard, string][] = [
  ["greenhouse", "acme"],
  ["lever", "acme"],
  ["ashby", "acme"],
  ["workday", "acme.wd3/careers"],
  ["workable", "acme"],
  ["teamtailor", "acme"],
  ["bamboohr", "acme"],
  ["recruitee", "acme"],
  ["breezy", "acme"],
  ["pinpoint", "acme"],
  ["personio", "acme"],
  ["smartrecruiters", "acme"],
  ["rippling", "acme"],
  ["jobadder", "acme"],
];

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("every board's listing request", () => {
  it("is tried again after a 429, so one rate-limited response doesn't lose the company for the night", { timeout: 30_000 }, async () => {
    const asked = new Map<string, number>();
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const key = url.origin + url.pathname;
      asked.set(key, (asked.get(key) ?? 0) + 1);
      if (asked.get(key) === 1) return new Response("slow down", { status: 429 });
      return new Response("not a board", { status: 404 });
    }) as typeof fetch;
    const results = await Promise.all(BOARDS.map(([board, id]) => fetchJobs(board, id).then((res) => [board, res] as const)));
    for (const [board, res] of results) {
      assert.equal(res.ok, false);
      assert.match(res.ok ? "" : res.reason, /not found/, `${board} gave up after the 429`);
    }
  });
});
