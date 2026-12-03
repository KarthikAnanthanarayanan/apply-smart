import { AsyncLocalStorage } from "node:async_hooks";

// runOnDemand(fn)                → sets the label, runs fn
// fn → scoreMatches            → (or parseResume)
//    → generateStructured
//      → generateContent
//        → withGeminiSlot       → isOnDemand() → true
//                              → limit 3, users' line → priority
//so run executes fn whcih executes withGeminiSlot which reads isOnDemand wbhcih gives it higher prioty

export const MAX_IN_FLIGHT = 12; // requests to gemini API concurrently
export const RESERVED_FOR_ON_DEMAND = 2; // of which these are always open for on demand

// A global boolean that is set during the queue stages to state whether it is ondemadn or nah
const onDemandContext = new AsyncLocalStorage<true>();

export function runOnDemand<T>(fn: () => Promise<T>): Promise<T> {
  return onDemandContext.run(true, fn); // All the adhoc plcaces call this to set an AI scan
}

export function isOnDemand(): boolean {
  return onDemandContext.getStore() === true; // returns the global bool (non-ondemand callers dont set it and thus is false)
}

const BACKGROUND_LIMIT = MAX_IN_FLIGHT - RESERVED_FOR_ON_DEMAND;
let inFlight = 0;
const waitingOnDemand: (() => void)[] = [];
const waitingBackground: (() => void)[] = [];

// releasing one of the 3 slots for others to pick up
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
  // it's only woken (and continues past this await) when another request finishes and frees a spot (push <-> shift coordination)
  // right so the previous request takes the current ones out and the current one takes it out for the next one and only then can the next one's promise be reoslved and it can run
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await request();
  } finally {
    release();
  }
}
