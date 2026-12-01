import { setTimeout as sleep } from "node:timers/promises";
import type { GeminiWork } from "./errors.js";

const RATE_WINDOW_MS = 60_000;
const ON_DEMAND_SHARE = 0.2; // of each per-minute limit, kept for requests a user is waiting on

// What was sent in the last minute, oldest first. Calls wait for room under the per-minute limit instead of being rejected!
const sent: Record<GeminiWork, { at: number; count: number }[]> = {
  generation: [],
  embedding: [],
};

// How much of a per-minute limit a caller may use: all of it on demand, the rest of it in the background.
export function usableLimit(limit: number, onDemand: boolean): number {
  return onDemand
    ? limit
    : Math.max(1, limit - Math.ceil(limit * ON_DEMAND_SHARE));
}

// Whether count more fits in the window. An empty window always has room, so a request bigger than the limit still goes.
export function hasRoom(
  window: { at: number; count: number }[],
  now: number,
  count: number,
  limit: number,
): boolean {
  const used = window
    .filter((entry) => entry.at > now - RATE_WINDOW_MS)
    .reduce((sum, entry) => sum + entry.count, 0);
  return used === 0 || used + count <= limit;
}

export async function waitForRoom(
  work: GeminiWork,
  count: number,
  limit: number,
): Promise<void> {
  const window = sent[work];
  for (;;) {
    const now = Date.now();
    // Like an infinite for loop always auditing and keeping the sliding window in play!
    while (window.length > 0 && window[0]!.at <= now - RATE_WINDOW_MS)
      window.shift();
    if (hasRoom(window, now, count, limit)) {
      window.push({ at: now, count });
      return;
    }
    await sleep(window[0]!.at + RATE_WINDOW_MS - now + 100);
  }
}

// Fills this minute's window, for when a rejected request counts against the limit too.
export function fillWindow(work: GeminiWork, limit: number): void {
  sent[work].push({ at: Date.now(), count: limit });
}
