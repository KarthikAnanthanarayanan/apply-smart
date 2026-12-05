import { jsonBody, request } from "./client";

export type Level = "entry" | "mid" | "senior";

export interface Education {
  qualification: string;
  institution: string | null;
  graduation_year: number | null;
  completed: boolean;
}

// start and end are "YYYY-MM" or "YYYY"; a null end is the current role.
export interface ProfileRole {
  title: string;
  company: string | null;
  start: string | null;
  end: string | null;
  highlights: string[];
}

export interface ProfileProject {
  name: string;
  description: string;
  tools: string[];
}

export interface ConfirmedProfile {
  wanted_roles: string[]; // 1-5
  level: Level;
  education?: Education[];
  experience?: ProfileRole[];
  projects?: ProfileProject[];
}

export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number; // jobs scored so far
  scoring: boolean;
  shortlist: number; // jobs being scored
}

export function fetchProfile(token: string) {
  return request<SavedProfile>("/profile", { token });
}

export function confirmProfile(token: string, profile: ConfirmedProfile) {
  return request<{ ok: true; unmappedRoles: string[]; errors: string[] }>("/profile/confirm", {
    method: "POST",
    token,
    ...jsonBody(profile),
  });
}
