import type { ConfirmedProfile, Level, ProfileProject, ProfileRole } from "../../api/profile";
import type { ResumeProfile } from "../../api/resume";

export const MAX_ROLES = 5;

// The four levels the profile offers. A saved junior shows as Entry and an executive as Lead.
export const LEVEL_CHOICES: { label: string; level: Level }[] = [
  { label: "Entry", level: "entry" },
  { label: "Mid", level: "mid" },
  { label: "Senior", level: "senior" },
  { label: "Lead", level: "lead" },
];

export function shownLevel(level: Level): Level {
  if (level === "junior") return "entry";
  if (level === "executive") return "lead";
  return level;
}

export interface RoleDraft {
  title: string;
  company: string;
  dates: string; // "Feb 2024 – present"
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
  degree: string;
  gradYear: string;
  moreEducation: string[]; // education entries after the first, kept as they are
  experience: RoleDraft[];
  projects: ProjectDraft[];
  city: string | null;
  state: string | null;
}

export const blankDraft: Draft = {
  roles: [],
  level: "entry",
  institution: "",
  degree: "",
  gradYear: "",
  moreEducation: [],
  experience: [],
  projects: [],
  city: null,
  state: null,
};

// "Bachelor of Nursing, Western Sydney University (2026)" into its degree, institution and year.
export function readEducation(entry: string | undefined): { degree: string; institution: string; gradYear: string } {
  const text = (entry ?? "").trim();
  const year = /\(?\b((?:19|20)\d{2})\)?\s*$/.exec(text);
  const rest = (year ? text.slice(0, year.index) : text)
    .trim()
    .replace(/[,–-]\s*$/, "")
    .trim();
  const comma = rest.indexOf(",");
  if (comma === -1) return { degree: rest, institution: "", gradYear: year?.[1] ?? "" };
  return { degree: rest.slice(0, comma).trim(), institution: rest.slice(comma + 1).trim(), gradYear: year?.[1] ?? "" };
}

export function educationText(degree: string, institution: string, gradYear: string): string {
  const named = [degree.trim(), institution.trim()].filter(Boolean).join(", ");
  const year = gradYear.trim();
  if (!year) return named;
  return named ? `${named} (${year})` : year;
}

export function datesOf(start: string | null, end: string | null): string {
  if (!start && !end) return "";
  if (!start) return end ?? "";
  return `${start} – ${end ?? "present"}`;
}

// "Feb 2024 – present" back into start and end; a missing or "present" end is the current role.
export function readDates(dates: string): { start: string | null; end: string | null } {
  const [start = "", end = ""] = dates.split(/\s+[–—-]\s+|\s*[–—]\s*/).map((part) => part.trim());
  return {
    start: start || null,
    end: !end || /^(present|current|now)$/i.test(end) ? null : end,
  };
}

function roleDraft(role: ProfileRole): RoleDraft {
  return { title: role.title, company: role.company ?? "", dates: datesOf(role.start, role.end), points: role.highlights };
}

// One description box per project: the name leads it, as on a resume.
function projectDraft(project: ProfileProject): ProjectDraft {
  const named = project.name && !project.description.toLowerCase().startsWith(project.name.toLowerCase());
  return { name: project.name, desc: named ? `${project.name}: ${project.description}` : project.description, tools: project.tools };
}

function details(education: string[], experience: ProfileRole[], projects: ProfileProject[]) {
  const [first, ...more] = education;
  return {
    ...readEducation(first),
    moreEducation: more,
    experience: experience.map(roleDraft),
    projects: projects.map(projectDraft),
  };
}

export function draftFromProfile(profile: ConfirmedProfile): Draft {
  return {
    roles: profile.wanted_roles,
    level: shownLevel(profile.level),
    ...details(profile.education ?? [], profile.experience ?? [], profile.projects ?? []),
    city: profile.city,
    state: profile.state,
  };
}

export function draftFromResume(resume: ResumeProfile): Draft {
  return {
    roles: resume.suggested_roles.slice(0, MAX_ROLES),
    level: shownLevel(resume.level),
    ...details(resume.education, resume.experience, resume.projects),
    city: resume.city,
    state: resume.state,
  };
}

export function withRole(roles: string[], role: string): string[] {
  const text = role.trim();
  if (!text || roles.length >= MAX_ROLES || roles.some((r) => r.toLowerCase() === text.toLowerCase())) return roles;
  return [...roles, text];
}

export function profileFromDraft(draft: Draft): ConfirmedProfile {
  const education = educationText(draft.degree, draft.institution, draft.gradYear);
  return {
    wanted_roles: draft.roles,
    city: draft.city,
    state: draft.state,
    level: draft.level,
    education: [...(education ? [education] : []), ...draft.moreEducation],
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
