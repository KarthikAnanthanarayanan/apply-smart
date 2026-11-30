import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isBusy, verifyCandidates } from "../discoverCompanies.js";
import { withHostLock } from "../../ingest/ingestJobs.js";

describe("isBusy", () => {
  it("retries Common Crawl's rate limiting and server errors, not other failures", () => {
    assert.equal(isBusy(429), true);
    assert.equal(isBusy(503), true);
    assert.equal(isBusy(500), true);
    assert.equal(isBusy(404), false);
    assert.equal(isBusy(416), false);
  });
});

describe("verifyCandidates", () => {
  const sydney = { ok: true as const, jobs: [{ country: "Australia" }] as never };
  const candidate = (id: string) => ({ name: id, job_board: "workable" as const, company_board_id: id });

  it("tries boards that failed for a passing reason again, and skips the rest", async () => {
    const calls: string[] = [];
    const fetch = async (_board: string, id: string) => {
      calls.push(id);
      if (id === "gone") return { ok: false as const, reason: "board not found (404)", status: 404 };
      if (id === "busy" && calls.filter((c) => c === "busy").length === 1)
        return { ok: false as const, reason: "HTTP 429 Too Many Requests", status: 429 };
      if (id === "slow") return { ok: false as const, reason: "timed out after 15s" };
      return sydney;
    };
    const { kept, skipped } = await verifyCandidates(
      [candidate("busy"), candidate("gone"), candidate("slow"), candidate("fine")],
      fetch,
      0,
      0,
    );
    assert.deepEqual(kept.map((c) => c.company_board_id).sort(), ["busy", "fine"]);
    assert.equal(skipped, 2); // gone, and slow, which failed again
    assert.deepEqual(calls, ["busy", "gone", "slow", "fine", "busy", "slow"]);
  });

  it("waits for a sync already fetching from the same host", async () => {
    const events: string[] = [];
    let finishSync = () => {};
    const sync = withHostLock("workable", async () => {
      events.push("sync started");
      await new Promise<void>((resolve) => (finishSync = resolve));
      events.push("sync finished");
    });
    const verifying = verifyCandidates(
      [candidate("new-board")],
      async () => {
        events.push("discovery fetched");
        return sydney;
      },
      0,
      0,
    );
    await new Promise((resolve) => setImmediate(resolve));
    finishSync();
    await Promise.all([sync, verifying]);
    assert.deepEqual(events, ["sync started", "sync finished", "discovery fetched"]);
  });
});
