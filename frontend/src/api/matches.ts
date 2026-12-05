import { jsonBody, request } from "./client";
import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number | null; // 0-100; null for a More roles job applied to before it was scored
  matchedTitle: string | null; // the wanted role it matched, as the user wrote it
  appliedAt: string | null;
}

// Yours: every job scored 30+, topped up to 250, best first; Applied: newest applied first. More roles is fetchOtherJobs.
export type MatchView = "yours" | "applied";

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export interface MatchPage {
  matches: Match[];
  nextCursor: string | null;
  counts: MatchCounts;
}

export function fetchMatches(token: string, params: URLSearchParams, view: MatchView) {
  params.set("view", view);
  return request<MatchPage>(`/matches?${params}`, { token });
}

// Every other open job, newest first, unscored: the user's More roles.
export function fetchOtherJobs(token: string, params: URLSearchParams) {
  return request<{ jobs: Job[]; nextCursor: string | null }>(`/matches/others?${params}`, { token });
}

// Marks the user's match applied, or moves it back to Yours. Its applied_at as saved.
export async function setApplied(token: string, jobId: string, applied: boolean): Promise<string | null> {
  const result = await request<{ jobId: string; appliedAt: string | null }>(`/matches/${encodeURIComponent(jobId)}/applied`, {
    method: applied ? "POST" : "DELETE",
    token,
  });
  return result.appliedAt;
}

// Tells the server which jobs of Yours the user has seen (features/jobs/useSeenJobs.ts), for retraining the match
// model. keepalive lets it finish as the page goes away.
export async function sendSeen(token: string, jobIds: string[]): Promise<void> {
  await request<{ recorded: number }>("/matches/seen", { method: "POST", token, keepalive: true, ...jsonBody({ jobIds }) });
}
