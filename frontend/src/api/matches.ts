import { request } from "./client";
import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number;
  reasons: string[];
  checks: string[];
  scoredAt: string;
  appliedAt: string | null;
}

// Yours: open matches scoring 60 or more; More roles: the rest of the open ones; Clicked: the ones applied to.
export type MatchView = "open" | "yours" | "more" | "applied";

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export function fetchMatches(token: string, params: URLSearchParams, view: MatchView = "open") {
  if (view !== "open") params.set("view", view);
  return request<{ matches: Match[]; nextCursor: string | null; counts: MatchCounts }>(`/matches?${params}`, { token });
}

// Marks the user's match applied, or moves it back to their matches. Its applied_at as saved.
export async function setApplied(token: string, jobId: string, applied: boolean): Promise<string | null> {
  const result = await request<{ appliedAt: string | null }>(`/matches/${encodeURIComponent(jobId)}/applied`, {
    method: applied ? "POST" : "DELETE",
    token,
  });
  return result.appliedAt;
}
