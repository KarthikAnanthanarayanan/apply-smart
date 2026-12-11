import { setTimeout as sleep } from "node:timers/promises";
import { numberSettings } from "../../../shared/env.js";
import type { JobBoard } from "./http.js";

const REQUEST_INTERVAL_MS = 1_000; // 1s gap b/w requests so we don't get rate-limited (but doesn't apply for the 5 at one concurrent ones)

// Companies of a board fetched at once and support concurrency
const BOARD_CONCURRENCY: Partial<Record<JobBoard, number>> = { workday: 5, bamboohr: 5, teamtailor: 5, oracle: 5 };

// How many of a board's companies are fetched at once, at most SYNC_CONCURRENCY_MAX
export function syncConcurrency(board: JobBoard, max: number | null = numberSettings.syncConcurrencyMax()): number {
  return Math.min(BOARD_CONCURRENCY[board] ?? 1, max ?? Infinity);
}

// In memory data structure so all the board's follow these running number and waiting queue to sync multiple workers in that one process
const boardRuns = new Map<JobBoard, { running: number; waiting: (() => void)[] }>();
const nextSlotAt = new Map<JobBoard, number>();

// Runs fn for one of a board's companies, as the sync and discovery's verify both do: at most syncConcurrency of the
// board's companies at once, each start REQUEST_INTERVAL_MS after the board's last.
export async function withBoardTurn<T>(jobBoard: JobBoard, fn: () => Promise<T>): Promise<T> {
  const board = boardRuns.get(jobBoard) ?? { running: 0, waiting: [] };
  boardRuns.set(jobBoard, board);
  if (board.running < syncConcurrency(jobBoard)) board.running++;
  else await new Promise<void>((resolve) => board.waiting.push(resolve)); // the finishing run hands over its place

  try {
    const now = Date.now();
    const slot = Math.max(nextSlotAt.get(jobBoard) ?? 0, now);
    nextSlotAt.set(jobBoard, slot + REQUEST_INTERVAL_MS);
    if (slot > now) await sleep(slot - now);
    return await fn();
  } finally {
    const next = board.waiting.shift();
    if (next) next();
    else board.running--;
  }
}
