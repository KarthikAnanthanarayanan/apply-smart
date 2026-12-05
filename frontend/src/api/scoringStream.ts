import { config } from "../lib/config";
import { ApiError } from "./client";
import type { Match, MatchCounts } from "./matches";

// GET /matches/stream (project/docs/api-contract.md, Live scoring): the scoring run as server-sent events, read with
// fetch and a stream reader so the request can carry the Authorization header.

export interface ScoringProgress {
  scored: number; // jobs scored so far
  total: number; // jobs this run scores
  found: number; // matches saved so far
}

export type ScoringEvent =
  | ({ type: "progress" } & ScoringProgress)
  | { type: "matches"; matches: Match[] }
  | { type: "done"; counts: MatchCounts }
  | { type: "failed"; error: string };

// How a connection ended: the run finished (done or failed), or the connection closed before it did.
export type StreamEnd = "finished" | "dropped";

const FAILED = "We couldn’t finish scoring your jobs. Save your profile again to try once more.";

function toEvent(name: string, data: string): ScoringEvent | null {
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (name === "progress")
    return { type: "progress", scored: Number(b.scored) || 0, total: Number(b.total) || 0, found: Number(b.found) || 0 };
  if (name === "matches") return Array.isArray(b.matches) ? { type: "matches", matches: b.matches as Match[] } : null;
  if (name === "done") return b.counts && typeof b.counts === "object" ? { type: "done", counts: b.counts as MatchCounts } : null;
  if (name === "failed") return { type: "failed", error: typeof b.error === "string" && b.error ? b.error : FAILED };
  return null;
}

// Splits what has arrived into whole events (each ends with a blank line), keeping the unfinished tail for the next
// chunk. Comments (":") and unknown events are skipped; several data lines join with a newline, as SSE has it.
export function parseEvents(buffer: string): { events: ScoringEvent[]; rest: string } {
  const blocks = buffer.replace(/\r\n?/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: ScoringEvent[] = [];
  for (const block of blocks) {
    let name = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") name = value;
      else if (field === "data") data.push(value);
    }
    const event = data.length ? toEvent(name, data.join("\n")) : null;
    if (event) events.push(event);
  }
  return { events, rest };
}

// Reads one connection to the end. Every event goes to onEvent as it arrives; done or failed ends the run. A refused
// request (4xx) throws its sentence; a lost connection (or a 5xx) comes back as "dropped", to be opened again.
export async function readScoringStream(token: string, onEvent: (event: ScoringEvent) => void, signal: AbortSignal): Promise<StreamEnd> {
  let res: Response;
  try {
    res = await fetch(`${config.apiBase}/matches/stream`, {
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      cache: "no-store",
      signal,
    });
  } catch {
    return "dropped";
  }
  if (!res.ok || !res.body) {
    if (res.status >= 400 && res.status < 500) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new ApiError(typeof body?.error === "string" ? body.error : FAILED, res.status);
    }
    return "dropped";
  }
  const reader = res.body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop);
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) return "dropped";
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseEvents(buffer);
      buffer = parsed.rest;
      for (const event of parsed.events) {
        onEvent(event);
        if (event.type === "done" || event.type === "failed") {
          stop();
          return "finished";
        }
      }
    }
  } catch {
    return "dropped";
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
