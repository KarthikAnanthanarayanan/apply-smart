import { request } from "./client";
import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number;
  reasons: string[];
  checks: string[];
  scoredAt: string;
}

export function fetchMatches(token: string, params: URLSearchParams) {
  return request<{ matches: Match[]; nextCursor: string | null }>(`/matches?${params}`, { token });
}
