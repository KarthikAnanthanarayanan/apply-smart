import { describe, expect, it } from "vitest";
import type { ConfirmedProfile } from "../../../api/profile";
import {
  completedBy,
  datesText,
  draftAfterFailedSave,
  draftChanged,
  draftFromProfile,
  draftProblem,
  graduationText,
  monthYear,
  profileFromDraft,
  readDates,
  withRole,
} from "../draft";

const saved: ConfirmedProfile = {
  wanted_roles: ["Registered Nurse"],
  level: "entry",
  education: [
    { qualification: "Bachelor of Nursing", institution: "Western Sydney University", graduation_year: 2026, completed: false },
    { qualification: "Basic Life Support certificate", institution: null, graduation_year: null, completed: true },
  ],
  experience: [
    {
      title: "Student Nurse, Surgical Ward",
      company: "Westmead Hospital",
      start: "2025-07",
      end: "2025-10",
      highlights: ["Cared for up to 5 post-operative patients a shift"],
    },
    { title: "Assistant in Nursing", company: "Bupa Aged Care Penrith", start: "2023-02", end: null, highlights: [] },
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
    expect([draft.degree, draft.institution, draft.gradYear, draft.completed]).toEqual([
      "Bachelor of Nursing",
      "Western Sydney University",
      "2026",
      false,
    ]);
    expect(draft.moreEducation).toEqual([saved.education![1]]);
    expect(draft.experience.map((role) => role.dates)).toEqual(["Jul 2025 – Oct 2025", "Feb 2023 – Present"]);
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
  it("shows a year, or Expected and the year while still studying", () => {
    expect(graduationText(2027, false)).toBe("Expected 2027");
    expect(graduationText("2021", true)).toBe("2021");
    expect(graduationText(null, false)).toBe("");
    expect(completedBy("2027", new Date("2026-12-05"))).toBe(false);
    expect(completedBy("2026", new Date("2026-12-05"))).toBe(true);
    expect(completedBy("", new Date("2026-12-05"))).toBe(true);
  });

  it("writes the first education back as its parts, leaving out an empty one", () => {
    const draft = draftFromProfile(saved);
    expect(
      profileFromDraft({ ...draft, degree: "Bachelor of Accounting", institution: " ", gradYear: "2021", completed: true }).education![0],
    ).toEqual({
      qualification: "Bachelor of Accounting",
      institution: null,
      graduation_year: 2021,
      completed: true,
    });
    expect(profileFromDraft({ ...draft, degree: "", institution: "", gradYear: "", moreEducation: [] }).education).toEqual([]);
  });

  it("shows dates as month and year, with Present for the current role", () => {
    expect(monthYear("2026-07")).toBe("Jul 2026");
    expect(monthYear("2026")).toBe("2026");
    expect(datesText("2026-07", null)).toBe("Jul 2026 – Present");
    expect(datesText("2019", "2021-12")).toBe("2019 – Dec 2021");
    expect(datesText(null, null)).toBe("");
  });

  it("reads typed dates back into YYYY-MM or YYYY, with Present as the current role", () => {
    expect(readDates("Feb 2024 – present")).toEqual({ start: "2024-02", end: null });
    expect(readDates("January 2017 - Jun 2021")).toEqual({ start: "2017-01", end: "2021-06" });
    expect(readDates("03/2020 – 2022")).toEqual({ start: "2020-03", end: "2022" });
    expect(readDates("")).toEqual({ start: null, end: null });
  });
});

describe("draftAfterFailedSave", () => {
  const before = draftFromProfile(saved);
  const sent = { ...before, roles: [...before.roles, "Midwife"] };

  it("puts an edit back to the profile as it was saved", () => {
    expect(draftAfterFailedSave("save", sent, sent, before)).toBe(before);
  });

  it("keeps edits made after the save, to show as unsaved", () => {
    const newer = { ...sent, level: "senior" as const };
    expect(draftAfterFailedSave("save", newer, sent, before)).toBe(newer);
  });

  it("keeps a new profile's draft, to try again", () => {
    expect(draftAfterFailedSave("create", before, sent, before)).toBe(sent);
    expect(draftAfterFailedSave("confirm", before, sent, before)).toBe(sent);
  });
});
