import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { RoleOutcome } from "./resolveRoles.js";

// Each employer's outcomes as soon as they're known, so a run that stops can resume without searching again for the
// employers it finished. A line holds the list's companies row id: a checkpoint from another database (whose job ids
// mean nothing here) is never read back.
export interface Checkpoint {
  done(employer: string): RoleOutcome[] | null;
  save(employer: string, outcomes: RoleOutcome[]): void;
}

interface Line {
  listId: string;
  employer: string;
  outcomes: RoleOutcome[];
}

export function fileCheckpoint(path: string, listId: string): Checkpoint {
  const finished = new Map<string, RoleOutcome[]>();
  if (existsSync(path)) {
    for (const text of readFileSync(path, "utf8").split("\n")) {
      if (!text.trim()) continue;
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        continue; // a line cut short when the run stopped
      }
      if (line.listId === listId && Array.isArray(line.outcomes)) finished.set(line.employer, line.outcomes);
    }
  }
  return {
    done: (employer) => finished.get(employer) ?? null,
    save: (employer, outcomes) => appendFileSync(path, `${JSON.stringify({ listId, employer, outcomes } satisfies Line)}\n`),
  };
}
