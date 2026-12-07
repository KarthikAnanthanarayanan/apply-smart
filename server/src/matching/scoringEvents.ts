import pg from "pg";
import { query } from "../shared/database.js";
import { requireEnv } from "../shared/env.js";
import { errorMessage } from "../shared/errors.js";
import { scoreMatches, type RunEvent, type ScoringResult } from "./scoreMatches.js";

// How a scoring run tells the API what it's doing, so the API can stream it to the user (GET /matches/stream): the
// worker sends each event with Postgres's NOTIFY on CHANNEL, and the API LISTENs. An event names the user and the run
// (its pg-boss job), so a retry or a new run starts afresh.
const CHANNEL = "scoring";

export type ScoringEvent = { userId: string; runId: string } & (
  | { kind: "progress"; scored: number; total: number; found: number } // jobs scored, jobs the run scores, matches saved
  | { kind: "saved"; jobIds: string[] } // matches just saved, best first
  | { kind: "done" }
  | { kind: "failed" }
);

// The longest NOTIFY payload Postgres takes is 8000 bytes; a saved event of 100 job ids is about 3,900.
const MAX_PAYLOAD = 7900;

// Sends the event to every listening API. It never throws: a run doesn't fail because nobody heard it.
export async function notifyScoring(
  event: ScoringEvent,
  send: (payload: string) => Promise<unknown> = (payload) => query("select pg_notify($1, $2)", [CHANNEL, payload]),
): Promise<void> {
  const payload = JSON.stringify(event);
  if (payload.length > MAX_PAYLOAD) {
    console.error(`A scoring event of ${payload.length} characters is too long to send: ${payload.slice(0, 200)}`);
    return;
  }
  await send(payload).catch((err) => console.warn(`Telling the API about user ${event.userId}'s scoring failed: ${errorMessage(err)}`));
}

export function readScoringEvent(payload: string | undefined): ScoringEvent | null {
  try {
    const event = JSON.parse(payload ?? "") as ScoringEvent;
    return typeof event.userId === "string" && typeof event.runId === "string" && typeof event.kind === "string" ? event : null;
  } catch {
    return null;
  }
}

// Listens for scoring events on its own connection for as long as the process runs, connecting again (after a pause)
// whenever the connection drops. Events sent while it's away are lost: the stream checks pg-boss as well
// (api/scoringStream.ts). stop() ends it.
export function listenForScoring(
  onEvent: (event: ScoringEvent) => void,
  { connectionString = requireEnv("DATABASE_URL")[0], retryMs = 2_000 }: { connectionString?: string; retryMs?: number } = {},
): { ready: Promise<void>; stop: () => Promise<void> } {
  let client: pg.Client | null = null;
  let stopped = false;
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const connect = async () => {
    if (stopped) return;
    const next = new pg.Client({ connectionString });
    next.on("notification", (message) => {
      const event = message.channel === CHANNEL ? readScoringEvent(message.payload) : null;
      if (event) onEvent(event);
    });
    const again = (err?: unknown) => {
      if (client !== next) return;
      client = null;
      next.end().catch(() => {});
      if (stopped) return;
      if (err) console.warn(`The scoring events connection dropped, connecting again: ${errorMessage(err)}`);
      setTimeout(() => void connect(), retryMs).unref();
    };
    next.on("error", again);
    next.on("end", () => again());
    client = next;
    try {
      await next.connect();
      await next.query(`listen ${CHANNEL}`);
      markReady();
    } catch (err) {
      again(err);
    }
  };
  void connect();
  return {
    ready,
    stop: async () => {
      stopped = true;
      const open = client;
      client = null;
      await open?.end().catch(() => {});
    },
  };
}

// Runs a user's scoring run (a pg-boss job: runId is its id), telling the API each step, then done, or failed when
// it fails its last attempt. It throws when the run fails, so pg-boss tries it again.
export async function scoreAndTell(
  { userId, runId, lastAttempt, incremental = false }: { userId: string; runId: string; lastAttempt: boolean; incremental?: boolean },
  {
    score = (id, onEvent) => scoreMatches(id, undefined, { onEvent, incremental }),
    notify = notifyScoring,
  }: {
    score?: (userId: string, onEvent: (event: RunEvent) => Promise<void>) => Promise<ScoringResult>;
    notify?: (event: ScoringEvent) => Promise<void>;
  } = {},
): Promise<void> {
  const tell = (event: RunEvent | { kind: "done" } | { kind: "failed" }) => notify({ userId, runId, ...event });
  let failure: unknown = null;
  try {
    const { errors } = await score(userId, tell);
    if (errors.length > 0) failure = new Error(errors.join("\n"));
  } catch (err) {
    failure = err;
  }
  if (failure === null) return tell({ kind: "done" });
  if (lastAttempt) await tell({ kind: "failed" });
  throw failure;
}
