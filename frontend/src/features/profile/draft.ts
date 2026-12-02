import type { ConfirmedProfile, Level } from "../../api/profile";
import type { ResumeProfile } from "../../api/resume";
import { sameRoles } from "../../lib/format";

export const MAX_ROLES = 5;

export interface Draft {
  roles: string[];
  newRole: string;
  level: Level;
  state: string;
  city: string;
}

export const blankDraft: Draft = { roles: [], newRole: "", level: "entry", state: "", city: "" };

export function draftFromProfile(profile: ConfirmedProfile): Draft {
  return { roles: profile.wanted_roles, newRole: "", level: profile.level, state: profile.state, city: profile.city ?? "" };
}

export function draftFromResume(resume: ResumeProfile, fallback: Draft = blankDraft): Draft {
  return {
    roles: resume.suggested_roles.slice(0, MAX_ROLES),
    newRole: "",
    level: resume.level ?? fallback.level,
    state: resume.state ?? fallback.state,
    city: resume.city ?? fallback.city,
  };
}

function hasRole(roles: string[], role: string): boolean {
  return roles.some((r) => r.toLowerCase() === role.toLowerCase());
}

export function withRole(roles: string[], role: string): string[] {
  if (!role || hasRole(roles, role) || roles.length >= MAX_ROLES) return roles;
  return [...roles, role];
}

export function profileFromDraft(draft: Draft): ConfirmedProfile {
  return {
    wanted_roles: withRole(draft.roles, draft.newRole.trim()),
    city: draft.city.trim() || null,
    state: draft.state,
    level: draft.level,
  };
}

export function draftProblem(profile: ConfirmedProfile): { message: string; field: string } | null {
  if (profile.wanted_roles.length === 0) return { message: "Add at least one role first", field: "pr-role" };
  if (!profile.state) return { message: "Choose your state or territory first", field: "pr-state" };
  return null;
}

export function draftChanged(draft: Draft, saved: ConfirmedProfile): boolean {
  const edited = profileFromDraft(draft);
  return (
    !sameRoles(edited.wanted_roles, saved.wanted_roles) ||
    edited.level !== saved.level ||
    edited.state !== saved.state ||
    edited.city !== (saved.city ?? null)
  );
}
