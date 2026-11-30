import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JobState, type BatchJob, type InlinedRequest } from "@google/genai";
import { runBatch, splitBySize, type BatchApi } from "../batch.js";

const request = (text: string): InlinedRequest => ({ contents: text });

function fakeApi(states: JobState[], responses?: BatchJob["dest"]) {
  const calls = { created: 0, cancelled: [] as string[] };
  let polls = 0;
  const api: BatchApi = {
    create: async () => {
      calls.created++;
      return { name: `batches/${calls.created}`, state: JobState.JOB_STATE_PENDING };
    },
    get: async (name) => ({
      name,
      state: states[Math.min(polls++, states.length - 1)],
      dest: responses,
    }),
    cancel: async (name) => {
      calls.cancelled.push(name);
    },
  };
  return { api, calls };
}

describe("runBatch", () => {
  it("returns each request's response in order once the job succeeds", async () => {
    const { api } = fakeApi([JobState.JOB_STATE_RUNNING, JobState.JOB_STATE_SUCCEEDED], {
      inlinedResponses: [
        { response: { text: "first" } as never },
        { error: { message: "blocked" } },
      ],
    });
    const results = await runBatch([request("a"), request("b")], { displayName: "test", pollMs: 1 }, api);
    assert.equal((results[0] as { text: string }).text, "first");
    assert.ok(results[1] instanceof Error);
    assert.equal((results[1] as Error).message, "blocked");
  });

  it("throws when the job fails, so the caller falls back to live", async () => {
    const { api } = fakeApi([JobState.JOB_STATE_FAILED]);
    await assert.rejects(runBatch([request("a")], { displayName: "test", pollMs: 1 }, api), /JOB_STATE_FAILED/);
  });

  it("cancels and throws when the job isn't done in time", async () => {
    const { api, calls } = fakeApi([JobState.JOB_STATE_RUNNING]);
    await assert.rejects(
      runBatch([request("a")], { displayName: "test", pollMs: 5, timeoutMs: 20 }, api),
      /not done after/,
    );
    assert.deepEqual(calls.cancelled, ["batches/1"]);
  });

  it("throws when the job can't be created", async () => {
    const { api } = fakeApi([]);
    api.create = async () => {
      throw new Error("FAILED_PRECONDITION");
    };
    await assert.rejects(runBatch([request("a")], { displayName: "test" }, api), /FAILED_PRECONDITION/);
  });

  it("throws when the number of responses doesn't match", async () => {
    const { api } = fakeApi([JobState.JOB_STATE_SUCCEEDED], { inlinedResponses: [] });
    await assert.rejects(runBatch([request("a")], { displayName: "test", pollMs: 1 }, api), /0 responses for 1/);
  });
});

describe("splitBySize", () => {
  it("starts a new chunk before one would pass the size", () => {
    const items = ["aaaa", "bbbb", "cccc"]; // 6 bytes each as JSON
    assert.deepEqual(splitBySize(items, 12), [["aaaa", "bbbb"], ["cccc"]]);
    assert.deepEqual(splitBySize(items, 5), [["aaaa"], ["bbbb"], ["cccc"]]);
  });
});
