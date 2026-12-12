import pg from "pg";
import { query } from "../shared/database.js";
import { requireEnv } from "../shared/env.js";
import { errorMessage } from "../shared/errors.js";
import { scoreMatches, type RunEvent } from "./scoreMatches.js";

// How a scoring run tells the API what it's doing, so the API can stream it to the user (GET /matches/stream): the
// worker sends each event with Postgres's NOTIFY on CHANNEL, and the API LISTENs. An event names the user and the run
// (its pg-boss job), so a retry or a new run starts afresh.
const CHANNEL = "scoring";

export type ScoringEvent = { userId: string; runId: string } & (RunEvent | { kind: "done" } | { kind: "failed" });

interface Listener {
  connectionString: string;
  onEvent: (event: ScoringEvent) => void;
  client: pg.Client | null;
  stopped: boolean;
  markReady: () => void;
}

async function connect(listener: Listener) {
  if (listener.stopped) return;
  const next = new pg.Client({ connectionString: listener.connectionString });
  next.on("notification", (message) => {
    if (message.channel !== CHANNEL) return;
    let event: ScoringEvent | null;
    try {
      event = JSON.parse(message.payload ?? "") as ScoringEvent | null;
    } catch {
      return; // not an event
    }
    if (typeof event?.userId === "string" && typeof event.runId === "string" && typeof event.kind === "string") listener.onEvent(event);
  });
  next.on("error", (err) => again(listener, next, err));
  next.on("end", () => again(listener, next));
  listener.client = next;
  try {
    await next.connect();
    await next.query(`listen ${CHANNEL}`);
    listener.markReady();
  } catch (err) {
    again(listener, next, err);
  }
}

function again(listener: Listener, next: pg.Client, err?: unknown) {
  if (listener.client !== next) return;
  listener.client = null;
  next.end().catch(() => {});
  if (listener.stopped) return;
  if (err) console.warn(`The scoring events connection dropped, connecting again: ${errorMessage(err)}`);
  setTimeout(() => void connect(listener), 2_000).unref();
}

// Listens for scoring events on its own connection for as long as the process runs, connecting again (after a pause)
// whenever the connection drops. Events sent while it's away are lost: the stream checks pg-boss as well
// (api/scoringStream.ts). stop() ends it.
export function listenForScoring(onEvent: (event: ScoringEvent) => void): { ready: Promise<void>; stop: () => Promise<void> } {
  const [connectionString] = requireEnv("DATABASE_URL");
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const listener: Listener = { connectionString, onEvent, client: null, stopped: false, markReady };
  void connect(listener);
  return {
    ready,
    stop: async () => {
      listener.stopped = true;
      const open = listener.client;
      listener.client = null;
      await open?.end().catch(() => {});
    },
  };
}

// Sends the event to every listening API. It never throws: a run doesn't fail because nobody heard it.
async function tell(userId: string, runId: string, event: RunEvent | { kind: "done" } | { kind: "failed" }) {
  const payload = JSON.stringify({ userId, runId, ...event });
  // The longest NOTIFY payload Postgres takes is 8000 bytes; a saved event of 100 job ids is about 3,900.
  if (payload.length > 7900) {
    console.error(`A scoring event of ${payload.length} characters is too long to send: ${payload.slice(0, 200)}`);
    return;
  }
  await query("select pg_notify($1, $2)", [CHANNEL, payload]).catch((err) =>
    console.warn(`Telling the API about user ${userId}'s scoring failed: ${errorMessage(err)}`),
  );
}

// Runs a user's scoring run (a pg-boss job: runId is its id), telling the API each step, then done, or failed when
// it fails its last attempt. It throws when the run fails, so pg-boss tries it again.
export async function scoreAndTell({
  userId,
  runId,
  lastAttempt,
  incremental = false,
}: {
  userId: string;
  runId: string;
  lastAttempt: boolean;
  incremental?: boolean;
}): Promise<void> {
  let failure: unknown = null;
  try {
    const { errors } = await scoreMatches(userId, { onEvent: (event) => tell(userId, runId, event), incremental });
    if (errors.length > 0) failure = new Error(errors.join("\n"));
  } catch (err) {
    failure = err;
  }
  if (failure === null) return tell(userId, runId, { kind: "done" });
  if (lastAttempt) await tell(userId, runId, { kind: "failed" });
  throw failure;
}
