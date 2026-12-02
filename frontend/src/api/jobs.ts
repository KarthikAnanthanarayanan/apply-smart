import { jsonBody, request } from "./client";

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
}

export interface Chip {
  kind: "role" | "type" | "remote" | "place" | "company" | "text";
  label: string;
  param: "role" | "type" | "remote" | "state" | "company" | "q";
  value: string;
}

export interface Stats {
  jobs: number;
  employers: number;
  standardTitles: number;
}

export interface JobPage {
  jobs: Job[];
  nextCursor: string | null;
  total: number;
}

export function chipParams(chips: Chip[], extra: Record<string, string | null | undefined> = {}): URLSearchParams {
  const params = new URLSearchParams();
  const words = chips.filter((chip) => chip.param === "q").map((chip) => chip.value);
  for (const chip of chips) {
    if (chip.param !== "q") params.append(chip.param, chip.value);
  }
  if (words.length) params.set("q", words.join(" "));
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
  }
  return params;
}

export function fetchJobs(params: URLSearchParams) {
  return request<JobPage>(`/jobs?${params}`);
}

export function searchJobs(text: string) {
  return request<{ chips: Chip[]; source: "rules" | "ai" }>("/search", { method: "POST", ...jsonBody({ text }) });
}

export function fetchStats() {
  return request<Stats>("/stats");
}
