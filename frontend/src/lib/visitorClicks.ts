import type { Job } from "../api/jobs";
import { readStored, STORAGE_KEYS, writeStored } from "./storage";

// A visitor's Applied list lives on their device: each job they moved there with Apply, and when.
interface VisitorClick {
  at: string;
  job: Job;
}

// Kept under this key before the product was renamed ApplyAhead; moved to the new key the first time it's read.
const OLD_KEY = "applysmart:clicked";

function read(): Record<string, VisitorClick> {
  try {
    const old = readStored("local", OLD_KEY);
    if (old !== null) {
      if (readStored("local", STORAGE_KEYS.visitorClicks) === null) writeStored("local", STORAGE_KEYS.visitorClicks, old);
      writeStored("local", OLD_KEY, null);
    }
    const parsed: unknown = JSON.parse(readStored("local", STORAGE_KEYS.visitorClicks) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, VisitorClick>) : {};
  } catch {
    return {};
  }
}

function write(clicks: Record<string, VisitorClick>): void {
  writeStored("local", STORAGE_KEYS.visitorClicks, Object.keys(clicks).length ? JSON.stringify(clicks) : null);
}

// Most recently clicked first.
export function visitorClicks(): VisitorClick[] {
  return Object.values(read()).sort((a, b) => b.at.localeCompare(a.at));
}

export function visitorClicked(jobId: string): boolean {
  return jobId in read();
}

export function saveVisitorClick(job: Job, at: string = new Date().toISOString()): void {
  write({ ...read(), [job.jobId]: { at, job } });
}

export function removeVisitorClick(jobId: string): void {
  const clicks = read();
  delete clicks[jobId];
  write(clicks);
}
