import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../shared/env.js";
import type { JobBoard } from "./http.js";

// Boards whose companies each have their own host, so SYNC_OWN_HOST_CONCURRENCY of them are fetched at once; every other board's share one API host, so one at a time
const CONCURRENT_BOARDS = new Set<JobBoard>(["workday", "bamboohr", "teamtailor"]);

// How many of a board's companies are fetched at once, at most SYNC_CONCURRENCY_MAX
export function syncConcurrency(board: JobBoard): number {
  return Math.min(CONCURRENT_BOARDS.has(board) ? settings.syncOwnHostConcurrency : 1, settings.syncConcurrencyMax ?? Infinity);
}

// In memory data structure so all the board's follow these running number and waiting queue to sync multiple workers in that one process
const boardRuns = new Map<JobBoard, { running: number; waiting: (() => void)[] }>();
const nextSlotAt = new Map<JobBoard, number>();

// Waits for the board's next slot: its company starts and every page, description and name request go SYNC_START_INTERVAL_MS apart (already in sempahore below so dw about sync-concurrency)
export async function waitForBoardSlot(jobBoard: JobBoard): Promise<void> {
  const now = performance.now();
  const slot = Math.max(nextSlotAt.get(jobBoard) ?? now, now);
  nextSlotAt.set(jobBoard, slot + settings.syncStartIntervalMs);
  if (slot > now) await sleep(slot - now);
}

// Runs fn for a board and constraints to max concurrent workers
export async function withBoardTurn<T>(jobBoard: JobBoard, fn: () => Promise<T>): Promise<T> {
  const board = boardRuns.get(jobBoard) ?? { running: 0, waiting: [] };
  boardRuns.set(jobBoard, board);
  if (board.running < syncConcurrency(jobBoard)) board.running++;
  else await new Promise<void>((resolve) => board.waiting.push(resolve)); // the finishing run hands over its place below in next() and --

  try {
    await waitForBoardSlot(jobBoard);
    return await fn();
  } finally {
    const next = board.waiting.shift();
    if (next) next();
    else board.running--;
  }
}
