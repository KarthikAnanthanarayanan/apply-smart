import type { SSEStreamingApi } from "hono/streaming";
import type { Match, MatchCounts } from "../matching/listMatches.js";
import type { ScoringEvent } from "../matching/scoringEvents.js";

// GET /matches/stream: a user's scoring run as it goes. The worker sends each run's events with NOTIFY
// (matching/scoringEvents.ts); this process LISTENs and hands them to a ScoringRelay, which remembers each running
// run (its progress and the matches it has saved) and passes each event on to the user's open streams.

export interface Progress {
  scored: number;
  total: number;
  found: number;
}

export interface RunState {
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

  constructor(private readonly now = Date.now) {}

  handle(event: ScoringEvent): void {
    const at = this.now();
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
  timing?: StreamTiming;
}

export interface StreamTiming {
  progressMs: number; // progress at most this often
  checkMs: number; // how often pg-boss is asked whether the run is still going, in case its last event was missed
  keepAliveMs: number; // a comment this often, so proxies keep the connection open
}

export const STREAM_TIMING: StreamTiming = { progressMs: 250, checkMs: 2_000, keepAliveMs: 15_000 };

export const RUN_FAILED = "We couldn't finish finding your matches. Confirm your profile to try again, or they'll update tonight.";

type Item = ScoringEvent | { kind: "check" } | { kind: "flush" } | { kind: "closed" };

// Streams the user's run until it ends: progress, the matches saved so far (on joining a run already going), then each
// batch of matches as it's saved, and done or failed. With no run going it sends done straight away.
export async function streamScoring(sse: SSEStreamingApi, userId: string, deps: ScoringStreamDeps): Promise<void> {
  const timing = deps.timing ?? STREAM_TIMING;
  const items: Item[] = [];
  let wake: (() => void) | null = null;
  const push = (item: Item) => {
    items.push(item);
    wake?.();
  };
  const next = async (): Promise<Item> => {
    while (items.length === 0) await new Promise<void>((resolve) => (wake = resolve));
    wake = null;
    return items.shift()!;
  };

  const unsubscribe = deps.runs.subscribe(userId, push);
  sse.onAbort(() => push({ kind: "closed" }));
  const check = setInterval(() => push({ kind: "check" }), timing.checkMs);
  const keepAlive = setInterval(() => void sse.write(": keep-alive\n\n").catch(() => {}), timing.keepAliveMs);
  let flushTimer: NodeJS.Timeout | undefined;

  const sent = new Set<string>();
  let progressSentAt = -Infinity;
  let pending: Progress | null = null;
  const send = async (event: string, data: unknown) => sse.writeSSE({ event, data: JSON.stringify(data) });
  const sendProgress = async () => {
    if (!pending) return;
    const progress = pending;
    pending = null;
    progressSentAt = Date.now();
    await send("progress", progress);
  };
  const progress = async (latest: Progress) => {
    pending = latest;
    const wait = progressSentAt + timing.progressMs - Date.now();
    if (wait <= 0) await sendProgress();
    else flushTimer ??= setTimeout(() => ((flushTimer = undefined), push({ kind: "flush" })), wait);
  };
  const matches = async (jobIds: string[]) => {
    const fresh = jobIds.filter((id) => !sent.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) sent.add(id);
    const cards = await deps.matchCards(userId, fresh);
    if (cards.length > 0) await send("matches", { matches: cards });
  };
  // The run's last progress goes first unless one was sent within progressMs: done doesn't wait for it.
  const finish = async (failed: boolean) => {
    if (Date.now() - progressSentAt >= timing.progressMs) await sendProgress();
    if (failed) await send("failed", { error: RUN_FAILED });
    else await send("done", { counts: await deps.countMatchViews(userId) });
  };
  // Whether the run is over by pg-boss's account, finishing the stream if so.
  const ended = async () => {
    if (await deps.isScoring(userId)) return false;
    await finish(await deps.lastRunFailed(userId));
    return true;
  };

  try {
    const run = deps.runs.current(userId);
    if (run) {
      if (run.progress) await progress(run.progress);
      await matches(run.saved);
    } else if (await ended()) return;

    for (;;) {
      const item = await next();
      if (item.kind === "closed") return;
      if (item.kind === "check") {
        if (await ended()) return;
      } else if (item.kind === "flush") await sendProgress();
      else if (item.kind === "progress") await progress({ scored: item.scored, total: item.total, found: item.found });
      else if (item.kind === "saved") await matches(item.jobIds);
      else return await finish(item.kind === "failed");
    }
  } finally {
    unsubscribe();
    clearInterval(check);
    clearInterval(keepAlive);
    clearTimeout(flushTimer);
  }
}
