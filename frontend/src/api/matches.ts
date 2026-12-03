import { request } from "./client";
import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number;
  blockers: string[]; // requirements the user may not meet, such as "Needs AHPRA"
  scoredAt: string;
  appliedAt: string | null;
}

// Yours: every graded job not applied to, best first; Clicked: the ones applied to. More roles is fetchOtherJobs.
export type MatchView = "open" | "yours" | "applied";

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export function fetchMatches(token: string, params: URLSearchParams, view: MatchView = "open") {
  if (view !== "open") params.set("view", view);
  return request<{ matches: Match[]; nextCursor: string | null; counts: MatchCounts }>(`/matches?${params}`, { token });
}

// The jobs not graded for the user, newest posted first: their More roles.
export function fetchOtherJobs(token: string, params: URLSearchParams) {
  return request<{ jobs: Job[]; nextCursor: string | null }>(`/matches/others?${params}`, { token });
}

// Marks the user's match applied, or moves it back to their matches. Its applied_at as saved.
export async function setApplied(token: string, jobId: string, applied: boolean): Promise<string | null> {
  const result = await request<{ appliedAt: string | null }>(`/matches/${encodeURIComponent(jobId)}/applied`, {
    method: applied ? "POST" : "DELETE",
    token,
  });
  return result.appliedAt;
}
