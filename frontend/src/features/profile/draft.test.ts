import { describe, expect, it } from "vitest";
import type { ConfirmedProfile } from "../../api/profile";
import { draftChanged, draftFromProfile, draftProblem, profileFromDraft, withRole, type Draft } from "./draft";

const saved: ConfirmedProfile = { wanted_roles: ["Electrician"], city: "Ipswich", state: "Queensland", level: "senior" };

describe("profile draft", () => {
  it("adds a typed role that isn't there yet, up to five", () => {
    expect(withRole(["Electrician"], "electrician")).toEqual(["Electrician"]);
    expect(withRole(["a", "b", "c", "d", "e"], "f")).toHaveLength(5);
    expect(withRole([], "Foreman")).toEqual(["Foreman"]);
  });

  it("builds the profile to send, counting a role still being typed", () => {
    const draft: Draft = { roles: ["Electrician"], newRole: " Foreman ", level: "senior", state: "Queensland", city: "  " };
    expect(profileFromDraft(draft)).toEqual({ wanted_roles: ["Electrician", "Foreman"], city: null, state: "Queensland", level: "senior" });
  });

  it("names the first missing field", () => {
    expect(draftProblem({ ...saved, wanted_roles: [] })).toEqual({ message: "Add at least one role first", field: "pr-role" });
    expect(draftProblem({ ...saved, state: "" })).toEqual({ message: "Choose your state or territory first", field: "pr-state" });
    expect(draftProblem(saved)).toBeNull();
  });

  it("notices changes but not reordering or spacing", () => {
    const draft = draftFromProfile(saved);
    expect(draftChanged(draft, saved)).toBe(false);
    expect(draftChanged({ ...draft, roles: ["electrician "] }, saved)).toBe(false);
    expect(draftChanged({ ...draft, level: "lead" }, saved)).toBe(true);
    expect(draftChanged({ ...draft, city: "" }, saved)).toBe(true);
  });
});
