import { setTimeout as sleep } from "node:timers/promises";
import {
  JobState,
  type BatchJob,
  type GenerateContentResponse,
  type InlinedRequest,
} from "@google/genai";
import { cancelBatch, createBatch, getBatch } from "./client.js";

const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000; // nightly work waits this long before falling back to the live API
const DEFAULT_POLL_MS = 30_000;
const MAX_JOB_BYTES = 15 * 1024 * 1024; // inline batch jobs must stay under 20MB

const FINISHED = new Set<JobState | undefined>([
  JobState.JOB_STATE_SUCCEEDED,
  JobState.JOB_STATE_FAILED,
  JobState.JOB_STATE_CANCELLED,
  JobState.JOB_STATE_EXPIRED,
]);

export interface BatchOptions {
  displayName: string;
  timeoutMs?: number;
  pollMs?: number;
}

// Gemini calls a batch job needs, passed in so tests can run without Gemini.
export interface BatchApi {
  create: (requests: InlinedRequest[], displayName: string) => Promise<BatchJob>;
  get: (name: string) => Promise<BatchJob>;
  cancel: (name: string) => Promise<void>;
}

const geminiBatchApi: BatchApi = {
  create: createBatch,
  get: getBatch,
  cancel: cancelBatch,
};

// Runs requests through the Batch API and returns each one's response (or why it failed) in request order. Throws when
// a job can't be created, fails, or isn't done within the timeout (it's cancelled); callers then use the live API.
export async function runBatch(
  requests: InlinedRequest[],
  options: BatchOptions,
  api: BatchApi = geminiBatchApi,
): Promise<(GenerateContentResponse | Error)[]> {
  if (requests.length === 0) return [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + timeoutMs;

  const chunks = splitBySize(requests, MAX_JOB_BYTES);
  const jobs: BatchJob[] = [];
  try {
    for (const [i, chunk] of chunks.entries()) {
      const name = chunks.length > 1 ? `${options.displayName} ${i + 1}/${chunks.length}` : options.displayName;
      jobs.push(await api.create(chunk, name));
    }
  } catch (err) {
    await cancelAll(api, jobs);
    throw err;
  }
  console.log(`${options.displayName}: submitted ${requests.length} requests in ${jobs.length} batch job(s)`);

  const done = new Map<string, BatchJob>();
  while (done.size < jobs.length) {
    if (Date.now() >= deadline) {
      await cancelAll(api, jobs.filter((job) => !done.has(job.name!)));
      throw new Error(`${options.displayName}: batch not done after ${Math.round(timeoutMs / 60_000)} minutes, cancelled`);
    }
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
    for (const job of jobs) {
      if (done.has(job.name!)) continue;
      const latest = await api.get(job.name!);
      if (!FINISHED.has(latest.state)) continue;
      if (latest.state !== JobState.JOB_STATE_SUCCEEDED) {
        await cancelAll(api, jobs.filter((j) => j !== job && !done.has(j.name!)));
        throw new Error(`${options.displayName}: batch ${latest.name} ended ${latest.state}${latest.error?.message ? `: ${latest.error.message}` : ""}`);
      }
      done.set(job.name!, latest);
    }
  }

  return jobs.flatMap((job, i) => responsesOf(done.get(job.name!)!, chunks[i]!.length));
}

function responsesOf(job: BatchJob, expected: number): (GenerateContentResponse | Error)[] {
  const responses = job.dest?.inlinedResponses ?? [];
  if (responses.length !== expected)
    throw new Error(`batch ${job.name} returned ${responses.length} responses for ${expected} requests`);
  return responses.map((r) =>
    r.response ? r.response : new Error(r.error?.message ?? "no response in the batch result"),
  );
}

async function cancelAll(api: BatchApi, jobs: BatchJob[]): Promise<void> {
  for (const job of jobs) {
    try {
      await api.cancel(job.name!);
    } catch (err) {
      console.warn(`could not cancel batch ${job.name}:`, err instanceof Error ? err.message : err);
    }
  }
}

export function splitBySize<T>(items: T[], maxBytes: number): T[][] {
  const chunks: T[][] = [];
  let chunk: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (chunk.length > 0 && bytes + size > maxBytes) {
      chunks.push(chunk);
      chunk = [];
      bytes = 0;
    }
    chunk.push(item);
    bytes += size;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}
