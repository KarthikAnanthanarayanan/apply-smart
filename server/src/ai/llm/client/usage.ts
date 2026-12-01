import { AsyncLocalStorage } from "node:async_hooks";

export const ON_DEMAND_STEP = "on demand";
const UNNAMED_STEP = "other background";

// The nightly step a request is sent for, so the nightly log can say what each step used.
const stepContext = new AsyncLocalStorage<string>();
// Generation requests sent to Gemini since the process started, by step. Every attempt counts, retries included.
const sentByStep = new Map<string, number>();

export function runAsStep<T>(step: string, fn: () => Promise<T>): Promise<T> {
  return stepContext.run(step, fn);
}

export function countGenerationRequest(onDemand: boolean): void {
  const step = onDemand ? ON_DEMAND_STEP : (stepContext.getStore() ?? UNNAMED_STEP);
  sentByStep.set(step, (sentByStep.get(step) ?? 0) + 1);
}

export function generationRequestsByStep(): Map<string, number> {
  return new Map(sentByStep);
}
