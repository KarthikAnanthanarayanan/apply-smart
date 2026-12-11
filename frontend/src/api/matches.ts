import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number | null; // 0-100; null for a More roles job applied to before it was scored
  appliedAt: string | null;
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}
