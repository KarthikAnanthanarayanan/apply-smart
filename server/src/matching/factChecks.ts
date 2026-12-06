import { titleSeniority } from "../jobs/ingest/jobFacts.js";
import type { Education, Level } from "../resumes/profile.js";
import type { ProfileDetails } from "./profileText.js";

// What a profile shows that jobs' facts (jobFacts) are compared with: its level, its latest graduation year and where it
// is in its studies. Scoring (shortlist.ts) turns the comparison into the level and stage features and the graduation
// window cap, and nothing shows them. Experience is never a requirement: a job asking for more years is only
// graded lower, by its level.

// Where the person is in their studies: early (a qualification in progress that they finish more than a year from
// now), final-year (one they finish within a year) or graduated (none in progress). Students rank internships and
// graduate programs differently (the match model's stage features).
const PERSON_STAGES = ["early", "final", "graduated"] as const;
export type PersonStage = (typeof PERSON_STAGES)[number];

// What the profile shows, for comparing with jobs' facts.
export interface CandidateFacts {
  level: Level;
  yearsExperience: number | null;
  graduationYear: number | null; // the latest year of a degree or diploma, finished or expected
  stage: PersonStage;
}

const SCHOOL =
  /\b(HSC|VCE|ATAR|QCE|WACE|SACE|TCE|NTCET|high school|higher school certificate|certificate of education|secondary|year 12)\b/i;
// Study that doesn't make someone a student for internships and graduate programs: a trade or vocational certificate
// (an apprentice's Certificate III), a short professional course, or an apprenticeship or traineeship itself.
const NOT_STUDENT_STUDY = /\b(certificate (i{1,3}|iv|[1-4])|professional certificate|apprenticeship|traineeship)\b/i;

// An education entry as one line: "Bachelor of Nursing, Deakin University (2025)", or "(expected 2027)" while studying.
export function educationLine(entry: Education): string {
  const named = [entry.qualification, entry.institution].filter(Boolean).join(", ");
  if (entry.graduation_year === null) return named;
  return `${named} (${entry.completed ? "" : "expected "}${entry.graduation_year})`;
}

// The year the academic year that's on now ends in: from November, when Australian degrees finish, the next one.
export function academicYear(now: Date): number {
  return now.getMonth() >= 10 ? now.getFullYear() + 1 : now.getFullYear();
}

// A person's stage from their tertiary qualifications: early while one in progress ends after the current academic year
// (or gives no year), final-year while it ends in it, graduated with none in progress. School, trade and short courses
// don't count (NOT_STUDENT_STUDY), and nor does study beside a career: someone mid-level or senior is judged as working.
export function personStage(education: Education[], now = new Date(), level?: Level): PersonStage {
  if (level === "mid" || level === "senior") return "graduated";
  const studying = education.filter(
    (entry) => !entry.completed && !SCHOOL.test(entry.qualification) && !NOT_STUDENT_STUDY.test(entry.qualification),
  );
  if (studying.length === 0) return "graduated";
  const ends = studying.map((entry) => entry.graduation_year ?? Infinity);
  return Math.min(...ends) <= academicYear(now) ? "final" : "early";
}

export function candidateFacts(details: ProfileDetails, now = new Date()): CandidateFacts {
  const years = details.education
    .filter((entry) => !SCHOOL.test(entry.qualification) && !NOT_STUDENT_STUDY.test(entry.qualification) && entry.graduation_year !== null)
    .map((entry) => entry.graduation_year!);
  return {
    level: details.level,
    yearsExperience: details.years_experience,
    graduationYear: years.length > 0 ? Math.max(...years) : null,
    stage: personStage(details.education, now, details.level),
  };
}

// How senior the person is on the finer scale scoring compares jobs on (shortlist.ts: GRADES): entry under a year of
// experience 0 and from a year 1, mid 2, senior 3, and a senior whose roles lead a team or an organisation 4 or 5.
export function personGrade(candidate: Pick<CandidateFacts, "level" | "yearsExperience">, roleTitles: string[]): number {
  const grade = experienceGrade(candidate.level, candidate.yearsExperience);
  if (grade < 3) return grade;
  const leads = roleTitles.map(titleSeniority);
  return leads.includes("exec") ? 5 : leads.includes("lead") ? 4 : 3;
}

// The grade a level and years of experience give, before roles: a senior's is 3.
export function experienceGrade(level: Level, yearsExperience: number | null): number {
  if (level === "entry") return (yearsExperience ?? 0) >= 1 ? 1 : 0;
  return level === "mid" ? 2 : 3;
}
