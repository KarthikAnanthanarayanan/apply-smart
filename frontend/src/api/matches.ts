import { jsonBody, request } from "./client";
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

interface MatchPage {
  matches: Match[];
  nextCursor: string | null;
  counts: MatchCounts;
}

// Yours: every job scored 30+, topped up to 250, best first; Applied: newest applied first. More roles is fetchOtherJobs.
export function fetchMatches(token: string, params: URLSearchParams, view: "yours" | "applied") {
  params.set("view", view);
  return request<MatchPage>(`/matches?${params}`, { token });
}

// Every other open job, newest first, unscored: the user's More roles.
export function fetchOtherJobs(token: string, params: URLSearchParams) {
  return request<{ jobs: Job[]; nextCursor: string | null }>(`/matches/others?${params}`, { token });
}

// Marks the user's match applied, or moves it back to Yours.
export function setApplied(token: string, jobId: string, applied: boolean) {
  return request(`/matches/${encodeURIComponent(jobId)}/applied`, { method: applied ? "POST" : "DELETE", token });
}

// Tells the server which jobs of Yours the user has seen (features/jobs/useSeenJobs.ts), for retraining the match
// model. keepalive lets it finish as the page goes away.
export function sendSeen(token: string, jobIds: string[]) {
  return request("/matches/seen", { method: "POST", token, keepalive: true, ...jsonBody({ jobIds }) });
}
