import type { ConfirmedProfile, Education, Level, ProfileProject, ProfileRole } from "../../api/profile";
import type { ResumeProfile } from "../../api/resume";

const MAX_ROLES = 5;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Entry covers internships and graduate roles; Senior covers leads and managers.
export const LEVEL_CHOICES: { label: string; level: Level }[] = [
  { label: "Entry", level: "entry" },
  { label: "Mid", level: "mid" },
  { label: "Senior", level: "senior" },
];

export interface RoleDraft {
  title: string;
  company: string;
  dates: string; // "Jul 2026 – Present"
  points: string[];
}

export interface ProjectDraft {
  name: string;
  desc: string;
  tools: string[];
}

export interface Draft {
  roles: string[];
  level: Level;
  institution: string;
  degree: string; // the qualification
  gradYear: string;
  completed: boolean; // false: the year is when they expect to finish
  moreEducation: Education[]; // entries after the first, kept as they are
  experience: RoleDraft[];
  projects: ProjectDraft[];
}

export const blankDraft: Draft = {
  roles: [],
  level: "entry",
  institution: "",
  degree: "",
  gradYear: "",
  completed: true,
  moreEducation: [],
  experience: [],
  projects: [],
};

// "2026-07" reads "Jul 2026", "2026" reads "2026".
export function monthYear(value: string | null): string {
  if (!value) return "";
  const at = /^(\d{4})(?:-(\d{2}))?$/.exec(value.trim());
  if (!at) return value;
  const month = at[2] ? MONTHS[Number(at[2]) - 1] : undefined;
  return month ? `${month} ${at[1]}` : at[1]!;
}

// "Jul 2026 – Present": the role's dates as the page shows them.
export function datesText(start: string | null, end: string | null): string {
  if (!start && !end) return "";
  if (!start) return monthYear(end);
  return `${monthYear(start)} – ${end ? monthYear(end) : "Present"}`;
}

// One date as typed ("Jul 2026", "July 2026", "07/2026", "2026-07", "2026") into "YYYY-MM" or "YYYY"; null if it isn't one.
function readDate(text: string): string | null {
  const t = text.trim();
  const iso = /^(\d{4})(?:-(\d{1,2}))?$/.exec(t);
  if (iso) return iso[2] ? `${iso[1]}-${iso[2].padStart(2, "0")}` : iso[1]!;
  const slash = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (slash && Number(slash[1]) >= 1 && Number(slash[1]) <= 12) return `${slash[2]}-${slash[1]!.padStart(2, "0")}`;
  const named = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t);
  const month = named ? MONTHS.findIndex((m) => m.toLowerCase() === named[1]!.toLowerCase()) : -1;
  if (named && month >= 0) return `${named[2]}-${String(month + 1).padStart(2, "0")}`;
  return null;
}

// "Feb 2024 – Present" back into start and end; a missing or "Present" end is the current role.
export function readDates(dates: string): { start: string | null; end: string | null } {
  const [start = "", end = ""] = dates.split(/\s+[–—-]\s+|\s*[–—]\s*/).map((part) => part.trim());
  return {
    start: start ? readDate(start) : null,
    end: !end || /^(present|current|now)$/i.test(end) ? null : readDate(end),
  };
}

// "Expected 2027" while studying, else the year.
export function graduationText(year: number | string | null, completed: boolean): string {
  const y = String(year ?? "").trim();
  if (!y) return "";
  return completed ? y : `Expected ${y}`;
}

function roleDraft(role: ProfileRole): RoleDraft {
  return { title: role.title, company: role.company ?? "", dates: datesText(role.start, role.end), points: role.highlights };
}

// One description box per project: the name leads it, as on a resume.
function projectDraft(project: ProfileProject): ProjectDraft {
  const named = project.name && !project.description.toLowerCase().startsWith(project.name.toLowerCase());
  return { name: project.name, desc: named ? `${project.name}: ${project.description}` : project.description, tools: project.tools };
}

function details(education: Education[], experience: ProfileRole[], projects: ProfileProject[]) {
  const [first, ...more] = education;
  return {
    degree: first?.qualification ?? "",
    institution: first?.institution ?? "",
    gradYear: first?.graduation_year ? String(first.graduation_year) : "",
    completed: first?.completed ?? true,
    moreEducation: more,
    experience: experience.map(roleDraft),
    projects: projects.map(projectDraft),
  };
}

export function draftFromProfile(profile: ConfirmedProfile): Draft {
  return {
    roles: profile.wanted_roles,
    level: profile.level,
    ...details(profile.education ?? [], profile.experience ?? [], profile.projects ?? []),
  };
}

export function draftFromResume(resume: ResumeProfile): Draft {
  return {
    roles: resume.suggested_roles.slice(0, MAX_ROLES),
    level: resume.level,
    ...details(resume.education, resume.experience, resume.projects),
  };
}

export function withRole(roles: string[], role: string): string[] {
  const text = role.trim();
  if (!text || roles.length >= MAX_ROLES || roles.some((r) => r.toLowerCase() === text.toLowerCase())) return roles;
  return [...roles, text];
}

// A year typed by hand: later than this year means still studying.
export function completedBy(gradYear: string, now: Date = new Date()): boolean {
  const year = Number(gradYear);
  return !year || year <= now.getFullYear();
}

function firstEducation(draft: Draft): Education[] {
  const qualification = draft.degree.trim();
  const institution = draft.institution.trim();
  const year = Number(draft.gradYear);
  if (!qualification && !institution && !year) return [];
  return [{ qualification, institution: institution || null, graduation_year: year || null, completed: draft.completed }];
}

export function profileFromDraft(draft: Draft): ConfirmedProfile {
  return {
    wanted_roles: draft.roles,
    level: draft.level,
    education: [...firstEducation(draft), ...draft.moreEducation],
    experience: draft.experience
      .map((role) => ({
        title: role.title.trim(),
        company: role.company.trim() || null,
        ...readDates(role.dates),
        highlights: role.points.map((point) => point.trim()).filter(Boolean),
      }))
      .filter((role) => role.title || role.company),
    projects: draft.projects
      .map((project) => {
        const description = project.desc.trim();
        const lead = /^([^:]{1,60}):\s/.exec(description);
        return { name: lead ? lead[1]!.trim() : project.name, description, tools: project.tools };
      })
      .filter((project) => project.description),
  };
}

export function draftProblem(draft: Draft): string | null {
  return draft.roles.length === 0 ? "Add at least one role first" : null;
}

// What the profile would save, so blank rows and spacing don't count as a change.
function saved(draft: Draft): string {
  const profile = profileFromDraft(draft);
  return JSON.stringify([profile.wanted_roles, profile.level, profile.education, profile.experience, profile.projects]);
}

export function draftChanged(draft: Draft, original: Draft): boolean {
  return saved(draft) !== saved(original);
}

// What the profile shows when a save failed. A new profile keeps the draft it sent, to try again. An edit goes back to
// the profile as it was saved before, unless it has been edited again since the save: those newer edits stay, and show
// as unsaved.
export function draftAfterFailedSave(kind: "create" | "confirm" | "save", shown: Draft, sent: Draft, before: Draft): Draft {
  if (kind !== "save") return sent;
  return draftChanged(shown, sent) ? shown : before;
}
