import { describe, expect, it } from "vitest";
import type { ConfirmedProfile } from "../../api/profile";
import { draftChanged, draftFromProfile, draftProblem, educationText, profileFromDraft, readDates, readEducation, withRole } from "./draft";

const saved: ConfirmedProfile = {
  wanted_roles: ["Registered Nurse"],
  city: "Penrith",
  state: "New South Wales",
  level: "junior",
  education: ["Bachelor of Nursing, Western Sydney University (2026)", "Basic Life Support certificate"],
  experience: [
    {
      title: "Student Nurse, Surgical Ward",
      company: "Westmead Hospital",
      start: "Jul 2025",
      end: "Oct 2025",
      highlights: ["Cared for up to 5 post-operative patients a shift"],
    },
    { title: "Assistant in Nursing", company: "Bupa Aged Care Penrith", start: "Feb 2023", end: null, highlights: [] },
  ],
  projects: [{ name: "Falls prevention audit", description: "Reviewed falls risk checks on a 30-bed wing.", tools: ["Clinical audit"] }],
};

describe("profile draft", () => {
  it("adds a typed role that isn't there yet, up to five", () => {
    expect(withRole(["Electrician"], "electrician")).toEqual(["Electrician"]);
    expect(withRole(["a", "b", "c", "d", "e"], "f")).toHaveLength(5);
    expect(withRole([], " Foreman ")).toEqual(["Foreman"]);
  });

  it("shows a saved profile in the page's fields", () => {
    const draft = draftFromProfile(saved);
    expect(draft.level).toBe("entry");
    expect([draft.degree, draft.institution, draft.gradYear]).toEqual(["Bachelor of Nursing", "Western Sydney University", "2026"]);
    expect(draft.moreEducation).toEqual(["Basic Life Support certificate"]);
    expect(draft.experience.map((role) => role.dates)).toEqual(["Jul 2025 – Oct 2025", "Feb 2023 – present"]);
    expect(draft.projects[0]!.desc).toBe("Falls prevention audit: Reviewed falls risk checks on a 30-bed wing.");
  });

  it("sends back what it was given when nothing changed", () => {
    const sent = profileFromDraft(draftFromProfile(saved));
    expect(sent.education).toEqual(saved.education);
    expect(sent.experience).toEqual(saved.experience);
    expect(sent.projects).toEqual([
      {
        name: "Falls prevention audit",
        description: "Falls prevention audit: Reviewed falls risk checks on a 30-bed wing.",
        tools: ["Clinical audit"],
      },
    ]);
  });

  it("drops blank roles, points and projects", () => {
    const draft = draftFromProfile(saved);
    const sent = profileFromDraft({
      ...draft,
      experience: [...draft.experience, { title: "", company: "", dates: "", points: [] }],
      projects: [...draft.projects, { name: "", desc: "  ", tools: [] }],
    });
    expect(sent.experience).toHaveLength(2);
    expect(sent.projects).toHaveLength(1);
  });

  it("needs a role", () => {
    expect(draftProblem({ ...draftFromProfile(saved), roles: [] })).toBe("Add at least one role first");
    expect(draftProblem(draftFromProfile(saved))).toBeNull();
  });

  it("notices changes but not blank rows or spacing", () => {
    const draft = draftFromProfile(saved);
    expect(draftChanged(draft, draftFromProfile(saved))).toBe(false);
    expect(draftChanged({ ...draft, projects: [...draft.projects, { name: "", desc: "", tools: [] }] }, draft)).toBe(false);
    expect(draftChanged({ ...draft, gradYear: "2027" }, draft)).toBe(true);
    expect(draftChanged({ ...draft, level: "mid" }, draft)).toBe(true);
  });
});

describe("education and dates", () => {
  it("reads a degree, institution and year, and writes them back", () => {
    expect(readEducation("Certificate III in Electrotechnology, TAFE NSW (2021)")).toEqual({
      degree: "Certificate III in Electrotechnology",
      institution: "TAFE NSW",
      gradYear: "2021",
    });
    expect(readEducation("Bachelor of Accounting")).toEqual({ degree: "Bachelor of Accounting", institution: "", gradYear: "" });
    expect(educationText("Bachelor of Accounting", "UTS", "2021")).toBe("Bachelor of Accounting, UTS (2021)");
    expect(educationText("", "", "")).toBe("");
  });

  it("splits dates into start and end, with present as the current role", () => {
    expect(readDates("Feb 2024 – present")).toEqual({ start: "Feb 2024", end: null });
    expect(readDates("Jan 2017 - Jun 2021")).toEqual({ start: "Jan 2017", end: "Jun 2021" });
    expect(readDates("")).toEqual({ start: null, end: null });
  });
});
