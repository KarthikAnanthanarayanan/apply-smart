import { jsonBody, request } from "./client";

export type Level = "entry" | "junior" | "mid" | "senior" | "lead" | "executive";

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
  wanted_roles: string[];
  level: Level;
  education?: string[];
  experience?: ProfileRole[];
  projects?: ProfileProject[];
}

export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number; // jobs graded so far
  scoring: boolean;
  shortlist: number; // jobs being graded: the ones closest to the roles wanted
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
