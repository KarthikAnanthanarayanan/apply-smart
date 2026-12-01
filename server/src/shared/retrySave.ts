import { setTimeout as sleep } from "node:timers/promises";

const RETRY_DELAYS_MS = [1_000, 2_000];

export const saveRetryPacing = { wait: (ms: number): Promise<unknown> => sleep(ms) };

export async function retrySave<T>(
  save: () => Promise<T>,
  failed: (result: T) => boolean = () => false,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const lastAttempt = attempt >= RETRY_DELAYS_MS.length;
    try {
      const result = await save();
      if (lastAttempt || !failed(result)) return result;
    } catch (err) {
      if (lastAttempt) throw err;
    }
    await saveRetryPacing.wait(RETRY_DELAYS_MS[attempt]!);
  }
}

export const saveFailed = (error: string | null): boolean => error !== null;
