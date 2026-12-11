import type { Job } from "../../api/jobs";
import { readStored, writeStored } from "../../lib/storage";

const KEY = "applyahead:clicked";
// Kept under this key before the product was renamed ApplyAhead; moved to the new key the first time it's read.
const OLD_KEY = "applysmart:clicked";

// A visitor's Applied list lives on their device: each job they moved there with Apply, and when.
function read(): Record<string, { at: string; job: Job }> {
  try {
    const old = readStored("local", OLD_KEY);
    if (old !== null) {
      if (readStored("local", KEY) === null) writeStored("local", KEY, old);
      writeStored("local", OLD_KEY, null);
    }
    const parsed: unknown = JSON.parse(readStored("local", KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, { at: string; job: Job }>) : {};
  } catch {
    return {};
  }
}

// Most recently clicked first.
export function visitorClicks() {
  return Object.values(read()).sort((a, b) => b.at.localeCompare(a.at));
}

// Puts a job in the list, applied at `at`, or takes it out (null).
export function saveVisitorClick(job: Job, at: string | null): void {
  const clicks = read();
  if (at) clicks[job.jobId] = { at, job };
  else delete clicks[job.jobId];
  writeStored("local", KEY, Object.keys(clicks).length ? JSON.stringify(clicks) : null);
}
