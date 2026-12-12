import type { SSEStreamingApi } from "hono/streaming";
import type { Match, MatchCounts } from "../matching/listMatches.js";
import type { ScoringEvent } from "../matching/scoringEvents.js";

// GET /matches/stream: a user's scoring run as it goes. The worker sends each run's events with NOTIFY
// (matching/scoringEvents.ts); this process LISTENs and hands them to a ScoringRelay, which remembers each running
// run (its progress and the matches it has saved) and passes each event on to the user's open streams.

interface Progress {
  scored: number;
  total: number;
  found: number;
}

interface RunState {
  runId: string;
  progress: Progress | null;
  saved: string[]; // job ids, in the order saved
  heardAt: number;
}

type Listener = (event: ScoringEvent) => void;

// A run not heard from in this long is forgotten: its done was missed, or its worker stopped.
const FORGET_AFTER_MS = 30 * 60_000;

export class ScoringRelay {
  readonly #runs = new Map<string, RunState>();
  readonly #listeners = new Map<string, Set<Listener>>();

  handle(event: ScoringEvent): void {
    const at = Date.now();
    for (const [userId, run] of this.#runs) if (at - run.heardAt > FORGET_AFTER_MS) this.#runs.delete(userId);
    if (event.kind === "done" || event.kind === "failed") this.#runs.delete(event.userId);
    else {
      let run = this.#runs.get(event.userId);
      if (run?.runId !== event.runId) {
        run = { runId: event.runId, progress: null, saved: [], heardAt: at };
        this.#runs.set(event.userId, run);
      }
      run.heardAt = at;
      if (event.kind === "progress") run.progress = { scored: event.scored, total: event.total, found: event.found };
      else run.saved.push(...event.jobIds);
    }
    for (const listener of this.#listeners.get(event.userId) ?? []) listener(event);
  }

  // The user's run going now, as far as this process has heard.
  current(userId: string): RunState | null {
    const run = this.#runs.get(userId);
    return run ? { ...run, progress: run.progress && { ...run.progress }, saved: [...run.saved] } : null;
  }

  subscribe(userId: string, listener: Listener): () => void {
    const listeners = this.#listeners.get(userId) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(userId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(userId);
    };
  }
}

export interface ScoringStreamDeps {
  runs: Pick<ScoringRelay, "current" | "subscribe">;
  isScoring: (userId: string) => Promise<boolean>; // a run queued or going (pg-boss)
  lastRunFailed: (userId: string) => Promise<boolean>;
  matchCards: (userId: string, jobIds: string[]) => Promise<Match[]>; // best first
  countMatchViews: (userId: string) => Promise<MatchCounts>;
}

const PROGRESS_MS = 250; // progress at most this often
const CHECK_MS = 2_000; // how often pg-boss is asked whether the run is still going, in case its last event was missed
const KEEP_ALIVE_MS = 15_000; // a comment this often, so proxies keep the connection open

export const RUN_FAILED =
  "We couldn't finish finding your matches. Confirm your profile to try again, or they'll update next time you open the app.";

type Item = ScoringEvent | { kind: "check" } | { kind: "flush" } | { kind: "closed" };

interface Stream {
  sse: SSEStreamingApi;
  userId: string;
  deps: ScoringStreamDeps;
  items: Item[];
  wake: (() => void) | null;
  flushTimer: NodeJS.Timeout | undefined;
  sent: Set<string>;
  progressSentAt: number;
  pending: Progress | null;
}

function push(stream: Stream, item: Item) {
  stream.items.push(item);
  stream.wake?.();
}

async function next(stream: Stream): Promise<Item> {
  while (stream.items.length === 0) await new Promise<void>((resolve) => (stream.wake = resolve));
  stream.wake = null;
  return stream.items.shift()!;
}

async function send(stream: Stream, event: string, data: unknown) {
  return stream.sse.writeSSE({ event, data: JSON.stringify(data) });
}

async function sendProgress(stream: Stream) {
  if (!stream.pending) return;
  const progress = stream.pending;
  stream.pending = null;
  stream.progressSentAt = Date.now();
  await send(stream, "progress", progress);
}

async function progress(stream: Stream, latest: Progress) {
  stream.pending = latest;
  const wait = stream.progressSentAt + PROGRESS_MS - Date.now();
  if (wait <= 0) await sendProgress(stream);
  else stream.flushTimer ??= setTimeout(() => ((stream.flushTimer = undefined), push(stream, { kind: "flush" })), wait);
}

async function matches(stream: Stream, jobIds: string[]) {
  const fresh = jobIds.filter((id) => !stream.sent.has(id));
  if (fresh.length === 0) return;
  for (const id of fresh) stream.sent.add(id);
  const cards = await stream.deps.matchCards(stream.userId, fresh);
  if (cards.length > 0) await send(stream, "matches", { matches: cards });
}

// The run's last progress goes first unless one was sent within PROGRESS_MS: done doesn't wait for it.
async function finish(stream: Stream, failed: boolean) {
  if (Date.now() - stream.progressSentAt >= PROGRESS_MS) await sendProgress(stream);
  if (failed) await send(stream, "failed", { error: RUN_FAILED });
  else await send(stream, "done", { counts: await stream.deps.countMatchViews(stream.userId) });
}

// Whether the run is over by pg-boss's account, finishing the stream if so.
async function ended(stream: Stream) {
  if (await stream.deps.isScoring(stream.userId)) return false;
  await finish(stream, await stream.deps.lastRunFailed(stream.userId));
  return true;
}

// Streams the user's run until it ends: progress, the matches saved so far (on joining a run already going), then each
// batch of matches as it's saved, and done or failed. With no run going it sends done straight away.
export async function streamScoring(sse: SSEStreamingApi, userId: string, deps: ScoringStreamDeps): Promise<void> {
  const stream: Stream = {
    sse,
    userId,
    deps,
    items: [],
    wake: null,
    flushTimer: undefined,
    sent: new Set(),
    progressSentAt: -Infinity,
    pending: null,
  };
  const unsubscribe = deps.runs.subscribe(userId, (event) => push(stream, event));
  sse.onAbort(() => push(stream, { kind: "closed" }));
  const check = setInterval(() => push(stream, { kind: "check" }), CHECK_MS);
  const keepAlive = setInterval(() => void sse.write(": keep-alive\n\n").catch(() => {}), KEEP_ALIVE_MS);

  try {
    const run = deps.runs.current(userId);
    if (run) {
      if (run.progress) await progress(stream, run.progress);
      await matches(stream, run.saved);
    } else if (await ended(stream)) return;

    for (;;) {
      const item = await next(stream);
      if (item.kind === "closed") return;
      if (item.kind === "check") {
        if (await ended(stream)) return;
      } else if (item.kind === "flush") await sendProgress(stream);
      else if (item.kind === "progress") await progress(stream, { scored: item.scored, total: item.total, found: item.found });
      else if (item.kind === "saved") await matches(stream, item.jobIds);
      else return await finish(stream, item.kind === "failed");
    }
  } finally {
    unsubscribe();
    clearInterval(check);
    clearInterval(keepAlive);
    clearTimeout(stream.flushTimer);
  }
}
