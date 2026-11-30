import { AsyncLocalStorage } from "node:async_hooks";

// Gemini requests in flight across the worker process. Background work (nightly tagging and scoring) may hold all
// but RESERVED_FOR_ON_DEMAND of them, and a waiting on-demand request always goes before a waiting background one,
// so a user waiting on a resume parse or their matches never queues behind the nightly run.
const MAX_IN_FLIGHT = 3;
const RESERVED_FOR_ON_DEMAND = 1;

const onDemandContext = new AsyncLocalStorage<true>();

// Gemini requests made inside fn are served as on-demand work.
export function runOnDemand<T>(fn: () => Promise<T>): Promise<T> {
  return onDemandContext.run(true, fn);
}

export function isOnDemand(): boolean {
  return onDemandContext.getStore() === true;
}

export interface GeminiGate {
  run<T>(onDemand: boolean, request: () => Promise<T>): Promise<T>;
}

export function createGeminiGate(maxInFlight: number, reservedForOnDemand: number): GeminiGate {
  const backgroundLimit = maxInFlight - reservedForOnDemand;
  let inFlight = 0;
  const waitingOnDemand: (() => void)[] = [];
  const waitingBackground: (() => void)[] = [];

  // A freed slot goes to the oldest on-demand request, else to the oldest background one if under its limit.
  // The slot is counted here, before the waiter wakes, so no other request can take it in between.
  function release(): void {
    inFlight--;
    const next =
      inFlight < maxInFlight && waitingOnDemand.length > 0
        ? waitingOnDemand.shift()
        : inFlight < backgroundLimit
          ? waitingBackground.shift()
          : undefined;
    if (next) {
      inFlight++;
      next();
    }
  }

  return {
    async run(onDemand, request) {
      const limit = onDemand ? maxInFlight : backgroundLimit;
      const waiting = onDemand ? waitingOnDemand : waitingBackground;
      if (inFlight < limit && waiting.length === 0) inFlight++;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        return await request();
      } finally {
        release();
      }
    },
  };
}

const gate = createGeminiGate(MAX_IN_FLIGHT, RESERVED_FOR_ON_DEMAND);

// Runs one Gemini request when a slot is free for the caller's priority.
export function withGeminiSlot<T>(request: () => Promise<T>): Promise<T> {
  return gate.run(isOnDemand(), request);
}
