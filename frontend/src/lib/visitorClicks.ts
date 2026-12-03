import type { Job } from "../api/jobs";
import { readStored, STORAGE_KEYS, writeStored } from "./storage";

// A visitor's Clicked list lives on their device: each job they opened with Apply, and when.
export interface VisitorClick {
  at: string;
  job: Job;
}

function read(): Record<string, VisitorClick> {
  try {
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

export function clearVisitorClicks(): void {
  write({});
}
