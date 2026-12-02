import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchJobs } from "../greenhouse.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function serve(jobs: Record<string, unknown>[]): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ jobs }), { headers: { "content-type": "application/json" } })) as typeof fetch;
}

const job = (id: number, internal_job_id: unknown) => ({
  id,
  title: "Nurse",
  location: { name: "Sydney, Australia" },
  internal_job_id,
});

describe("greenhouse fetchJobs", () => {
  it("keys shared jobs by internal_job_id, a number or a string", async () => {
    serve([job(1, 4456653005), job(2, "77")]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.sharedId),
      ["greenhouse:4456653005", "greenhouse:77"],
    );
  });

  it("gives no shared id for an empty or missing internal_job_id, so those jobs aren't merged", async () => {
    serve([job(1, ""), job(2, "  "), job(3, null)]);
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.sharedId),
      [null, null, null],
    );
  });
});
