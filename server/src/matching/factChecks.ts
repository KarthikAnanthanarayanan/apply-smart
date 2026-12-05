import { CREDENTIALS, titleSeniority, type Credential } from "../jobs/ingest/jobFacts.js";
import type { Education, Level } from "../resumes/profile.js";
import type { ProfileDetails } from "./profileText.js";

// What a profile shows that jobs' facts (jobFacts) are compared with: its level, the credentials it names, its latest
// graduation year and where it is in its studies. Scoring (shortlist.ts) turns the comparison into the level and stage
// features and caps, and nothing shows them. Experience is never a requirement: a job asking for more years is only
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
  credentials: Set<Credential>;
  graduationYear: number | null; // the latest year of a degree or diploma, finished or expected
  stage: PersonStage;
}

// Credentials a profile shows by naming them, or a role that needs them.
const PROFILE_CREDENTIALS: Partial<Record<Credential, RegExp>> = {
  ahpra:
    /\b(AHPRA|NMBA)\b|\bregistered (nurse|midwife|psychologist|pharmacist|physiotherapist|occupational therapist|dentist|paramedic|podiatrist|optometrist)\b|\benrolled nurse\b|\b(general|medical|specialist) registration\b/i,
  cpa_ca: /\b(CPA|CA ?ANZ|ACCA)\b|\bchartered accountant|\bcertified practising accountant/i,
  electrical_licence:
    /\belectrical (worker'?s?\s+|contractor'?s?\s+)?licen[cs]e\b|\b[AB][- ]grade\b|\blicensed electrician\b|\belectrician'?s? licen[cs]e\b/i,
  white_card: /\bwhite card\b|\bconstruction (safety )?induction\b|\bCPCC?WHS1001\b/i,
  driver_licence:
    /\bdriv(er|ers|ing)['’]?s?['’]?\s*licen[cs]e\b|\b(car|manual|[chml]r?)[- ]class licen[cs]e\b|\bclass [a-z]{1,2} licen[cs]e\b|\blicen[cs]e class\b/i,
  forklift_licence: /\bforklift\b|\bLF (class )?licen[cs]e\b/i,
  rsa: /\bRSA\b|\bresponsible service of alcohol\b/i,
  teacher_registration:
    /\b(VIT|NESA|QCT|TRBWA?|TQI)\b|\bteacher(s|'s)? registration\b|\b(registered|accredited|provisional(ly)? registered) teacher\b/i,
  // A health practitioner's AHPRA registration is their practising certificate.
  practising_certificate:
    /\bpractising certificate\b|\badmitted\b|\b(solicitor|lawyer|barrister|legal practitioner)\b|\b(AHPRA|NMBA)\b|\bregistered (nurse|midwife)\b/i,
  security_clearance: /\b(NV-?[12]|negative vetting|positive vetting|TSPV|AGSVA)\b|\b(baseline|security|defence) clearance\b/i,
};

// The credentials whose absence caps a job's score (matchFormula's credentialCap): a licence or registration a profile
// names when its holder has one. A driver licence profiles rarely mention however many hold it, and checks (police,
// Working with Children, NDIS) an employer arranges or a candidate gets in days, cap nothing.
export const CAPPING_CREDENTIALS: readonly Credential[] = [
  "ahpra",
  "cpa_ca",
  "electrical_licence",
  "white_card",
  "forklift_licence",
  "rsa",
  "teacher_registration",
  "practising_certificate",
  "security_clearance",
];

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
function academicYear(now: Date): number {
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
  const text = [
    details.summary,
    ...details.skills,
    ...details.education.map(educationLine),
    ...details.experience.flatMap((role) => [role.title, role.company ?? "", ...role.highlights]),
    ...details.projects.flatMap((project) => [project.name, project.description, ...project.tools]),
  ].join("\n");
  const credentials = new Set(CREDENTIALS.filter((key) => PROFILE_CREDENTIALS[key]?.test(text)));
  const years = details.education
    .filter((entry) => !SCHOOL.test(entry.qualification) && !NOT_STUDENT_STUDY.test(entry.qualification) && entry.graduation_year !== null)
    .map((entry) => entry.graduation_year!);
  return {
    level: details.level,
    yearsExperience: details.years_experience,
    credentials,
    graduationYear: years.length > 0 ? Math.max(...years) : null,
    stage: personStage(details.education, now, details.level),
  };
}

// The capping credentials the profile doesn't show, which cap a job that requires one.
export function missingCredentials(candidate: CandidateFacts): string[] {
  return CAPPING_CREDENTIALS.filter((key) => !candidate.credentials.has(key));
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
