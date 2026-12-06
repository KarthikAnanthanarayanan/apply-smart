import { setTimeout as sleep } from "node:timers/promises";

const RETRY_DELAYS_MS = [1_000, 2_000];

export const saveRetryPacing = { wait: (ms: number): Promise<unknown> => sleep(ms) };

// A save that threw is tried twice more, after 1s then 2s; the last attempt's error is thrown.
export async function retrySave<T>(save: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
    }
    await saveRetryPacing.wait(RETRY_DELAYS_MS[attempt]!);
  }
}
