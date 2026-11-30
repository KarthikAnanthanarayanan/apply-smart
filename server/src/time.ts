export const DAY_MS = 24 * 60 * 60 * 1000;

// The time days before now, in milliseconds.
export function daysBefore(now: number, days: number): number {
  return now - days * DAY_MS;
}
