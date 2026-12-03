import { ApiError, request } from "./client";
import type { Level, ProfileProject, ProfileRole } from "./profile";

export interface ResumeProfile {
  summary: string;
  city: string | null;
  state: string | null;
  level: Level;
  years_experience: number | null;
  suggested_roles: string[];
  skills: string[];
  experience: ProfileRole[];
  education: string[];
  projects: ProfileProject[];
}

export interface ResumeStatus {
  resumeId: string;
  status: "parsing" | "ready" | "failed";
  parseError?: string | null;
  profile?: ResumeProfile | null;
}

export async function fetchLatestResume(token: string): Promise<ResumeStatus | null> {
  try {
    return await request<ResumeStatus>("/resume", { token });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export function uploadResume(token: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  return request<{ resumeId: string; status: ResumeStatus["status"] }>("/resume", { method: "POST", body: form, token });
}
