import { AsyncLocalStorage } from "node:async_hooks";

// Embedding requests only: generation (the resume parse) waits in its own line (generate.ts, fairLine.ts).

export const MAX_IN_FLIGHT = 12; // embedding requests to the Gemini API at once
export const RESERVED_FOR_ON_DEMAND = 2; // of which these are always open for on demand

// Set for everything fn does, through every await: work a user is waiting on.
const onDemandContext = new AsyncLocalStorage<true>();

export function runOnDemand<T>(fn: () => Promise<T>): Promise<T> {
  return onDemandContext.run(true, fn);
}

export function isOnDemand(): boolean {
  return onDemandContext.getStore() === true;
}

const BACKGROUND_LIMIT = MAX_IN_FLIGHT - RESERVED_FOR_ON_DEMAND;
let inFlight = 0;
const waitingOnDemand: (() => void)[] = [];
const waitingBackground: (() => void)[] = [];

function release(): void {
  inFlight--;
  const next =
    inFlight < MAX_IN_FLIGHT && waitingOnDemand.length > 0
      ? waitingOnDemand.shift()
      : inFlight < BACKGROUND_LIMIT
        ? waitingBackground.shift()
        : undefined;
  if (next) {
    inFlight++;
    next();
  }
}

export async function withGeminiSlot<T>(request: () => Promise<T>): Promise<T> {
  const onDemand = isOnDemand();
  const limit = onDemand ? MAX_IN_FLIGHT : BACKGROUND_LIMIT;
  const waiting = onDemand ? waitingOnDemand : waitingBackground;
  if (inFlight < limit && waiting.length === 0) inFlight++;
  else await new Promise<void>((resolve) => waiting.push(resolve)); // release() counts it in flight before waking it
  try {
    return await request();
  } finally {
    release();
  }
}
