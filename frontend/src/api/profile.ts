import { jsonBody, request } from "./client";

export type Level = "entry" | "junior" | "mid" | "senior" | "lead" | "executive";
export const LEVELS: Level[] = ["entry", "junior", "mid", "senior", "lead", "executive"];

export interface ConfirmedProfile {
  wanted_roles: string[];
  city: string | null;
  state: string;
  level: Level;
}

export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number;
  scoring: boolean;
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
