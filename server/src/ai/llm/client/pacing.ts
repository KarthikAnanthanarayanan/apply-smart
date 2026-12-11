import { setTimeout as sleep } from "node:timers/promises";

const RATE_WINDOW_MS = 60_000;
const ON_DEMAND_SHARE = 0.2; // of each per-minute limit, kept for requests a user is waiting on

// The embedding requests sent in the last minute, oldest first. Calls wait for room under the per-minute limit instead
// of being rejected.
const sent: { at: number; count: number }[] = [];

// How much of a per-minute limit a caller may use: all of it on demand, the rest of it in the background.
export function usableLimit(limit: number, onDemand: boolean): number {
  return onDemand ? limit : Math.max(1, limit - Math.ceil(limit * ON_DEMAND_SHARE));
}

// Whether count more fits in the window. An empty window always has room, so a request bigger than the limit still goes.
export function hasRoom(window: { at: number; count: number }[], now: number, count: number, limit: number): boolean {
  const used = window.filter((entry) => entry.at > now - RATE_WINDOW_MS).reduce((sum, entry) => sum + entry.count, 0);
  return used === 0 || used + count <= limit;
}

export async function waitForRoom(count: number, limit: number): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (sent.length > 0 && sent[0]!.at <= now - RATE_WINDOW_MS) sent.shift();
    if (hasRoom(sent, now, count, limit)) {
      sent.push({ at: now, count });
      return;
    }
    await sleep(sent[0]!.at + RATE_WINDOW_MS - now + 100);
  }
}

// Fills this minute's window, for when a rejected request counts against the limit too.
export function fillWindow(limit: number): void {
  sent.push({ at: Date.now(), count: limit });
}
