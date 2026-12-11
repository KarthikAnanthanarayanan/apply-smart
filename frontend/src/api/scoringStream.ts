import type { Match, MatchCounts } from "./matches";

// GET /matches/stream: the scoring run as server-sent events.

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

export const SCORING_FAILED = "We couldn’t finish scoring your jobs. Save your profile again to try once more.";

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
    let b: Record<string, unknown> | null = null;
    try {
      b = data.length ? JSON.parse(data.join("\n")) : null;
    } catch {}
    if (!b || typeof b !== "object") continue;
    if (name === "progress")
      events.push({ type: "progress", scored: Number(b.scored) || 0, total: Number(b.total) || 0, found: Number(b.found) || 0 });
    else if (name === "matches" && Array.isArray(b.matches)) events.push({ type: "matches", matches: b.matches as Match[] });
    else if (name === "done" && b.counts && typeof b.counts === "object") events.push({ type: "done", counts: b.counts as MatchCounts });
    else if (name === "failed") events.push({ type: "failed", error: typeof b.error === "string" && b.error ? b.error : SCORING_FAILED });
  }
  return { events, rest };
}
