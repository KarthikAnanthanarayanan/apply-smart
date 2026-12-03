import { request } from "./client";

export interface Job {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  location: string | null;
  applyUrl: string | null;
  lastUpdated: string;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean; // one of the 20 open jobs posted most recently
}

export interface Stats {
  jobs: number;
  employers: number;
  standardTitles: number;
}

interface JobPage {
  jobs: Job[];
  nextCursor: string | null;
  total: number;
}

// The job list's query string: the search keywords, if any, and paging.
export function listParams(q: string, limit: number, cursor: string | null = null): URLSearchParams {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);
  return params;
}

export function fetchJobs(params: URLSearchParams) {
  return request<JobPage>(`/jobs?${params}`);
}

export function fetchStats() {
  return request<Stats>("/stats");
}
