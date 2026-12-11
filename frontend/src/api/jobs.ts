import { request } from "./client";

export type WorkMode = "on_site" | "hybrid" | "remote";
export type EmploymentType = "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual";

// The job card: one shape for every list.
export interface Job {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null; // "Sydney NSW", "Sydney NSW +3", "Remote (Australia)"
  pay: string | null; // "$78k–$85k", "$40/hr"; null when the ad doesn't say
  logoUrl: string | null; // a 96x96 WebP; null shows the company's initial
  applyUrl: string | null;
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null;
  isFresh: boolean; // one of the 20 open jobs posted most recently
  listing: boolean; // Apply opens the role's listing on a job site, not the employer's own page
}

export interface Stats {
  jobs: number;
  employers: number;
  workModes: WorkMode[]; // the work modes and employment types some job has: the filters offer only those
  employmentTypes: EmploymentType[];
}

interface JobPage {
  jobs: Job[];
  nextCursor: string | null;
  total: number;
}

export function fetchJobs(params: URLSearchParams) {
  return request<JobPage>(`/jobs?${params}`);
}

export function fetchStats() {
  return request<Stats>("/stats");
}
