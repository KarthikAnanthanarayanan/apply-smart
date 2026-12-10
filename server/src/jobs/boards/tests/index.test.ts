import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchJobs } from "../index.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("fetchJobs", () => {
  it("fails a board whose fetcher throws, rather than throwing out of the sync or discovery run", async () => {
    // Something no fetcher expects: a response that throws as it's read.
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      headers: {
        get: () => {
          throw new Error("unreadable headers");
        },
      },
    })) as unknown as typeof fetch;
    assert.deepEqual(await fetchJobs("greenhouse", "acme"), { ok: false, reason: "the fetcher failed: unreadable headers" });
  });
});
