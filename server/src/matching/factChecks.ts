import { CREDENTIALS, type Credential, type GraduationWindow, type JobFacts, type Seniority } from "../jobs/ingest/jobFacts.js";
import { LEVELS } from "../resumes/profile.js";
import type { ProfileDetails } from "./profileText.js";

// What a job's facts (jobFacts) say about a profile: how its seniority compares with their level, and the hard
// requirements their profile doesn't show they meet. Scoring turns these into a level adjustment and caps; the matches
// list shows the requirements as blockers. Experience is never one: a job asking for more years is only graded lower.

type Level = (typeof LEVELS)[number];

// What the profile shows, for comparing with jobs' facts.
export interface CandidateFacts {
  level: Level;
  credentials: Set<Credential>;
  graduationYear: number | null; // the latest year of a degree or diploma, finished or expected
  citizenship: "citizen" | "permanent_resident" | "visa" | null; // null when the profile doesn't say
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
  practising_certificate: /\bpractising certificate\b|\badmitted\b|\b(solicitor|lawyer|barrister|legal practitioner)\b/i,
  security_clearance: /\b(NV-?[12]|negative vetting|positive vetting|TSPV|AGSVA)\b|\b(baseline|security|defence) clearance\b/i,
};

// A credential a job lists that profiles rarely mention however many hold it: a missing one is a blocker but no cap.
const UNSTATED = new Set<Credential>(["driver_licence"]);

const SCHOOL = /\b(HSC|VCE|ATAR|QCE|WACE|SACE|high school|secondary|year 12)\b/i;
const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/g;

export function candidateFacts(details: ProfileDetails): CandidateFacts {
  const text = [
    details.summary,
    ...details.skills,
    ...details.education,
    ...details.experience.flatMap((role) => [role.title, role.company ?? "", ...role.highlights]),
    ...details.projects.flatMap((project) => [project.name, project.description, ...project.tools]),
  ].join("\n");
  const credentials = new Set(CREDENTIALS.filter((key) => PROFILE_CREDENTIALS[key]?.test(text)));
  const years = details.education
    .filter((entry) => !SCHOOL.test(entry))
    .flatMap((entry) => [...entry.matchAll(YEAR)].map((m) => Number(m[1])));
  return {
    level: details.level,
    credentials,
    graduationYear: years.length > 0 ? Math.max(...years) : null,
    citizenship: /\baustralian citizen/i.test(text)
      ? "citizen"
      : /\bpermanent resid/i.test(text)
        ? "permanent_resident"
        : /\bvisa\b|\bwork(ing)? rights\b/i.test(text)
          ? "visa"
          : null,
  };
}

// A job's seniority as a range of profile levels (entry, junior, mid, senior, lead, executive as 0 to 5).
export const SENIORITY_LEVELS: Record<Seniority, [number, number]> = {
  intern: [0, 0],
  graduate: [0, 0],
  entry: [0, 1],
  mid: [2, 2],
  senior: [3, 3],
  lead: [4, 4],
  exec: [5, 5],
};

// A hard requirement the profile doesn't show it meets: shownUnmet when the profile shows it doesn't (a graduation
// year outside the window, a visa when only citizens may apply), so it caps the score; otherwise only unknown.
export interface Unmet {
  kind: "graduation" | "citizenship" | "credential";
  blocker: string;
  caps: boolean;
}

export interface FactCheck {
  // How the job's seniority sits with the profile's level: in its range, levels above it (1 or more), below it, or
  // unknown when the job states none.
  level: "fits" | "below" | number | null;
  unmet: Unmet[]; // graduation, then citizenship, then credentials in CREDENTIALS order
}

export function checkFacts(facts: JobFacts, candidate: CandidateFacts, now = new Date()): FactCheck {
  const unmet: Unmet[] = [];
  if (facts.graduation) {
    const meets = meetsWindow(facts.graduation, candidate.graduationYear, now);
    if (meets !== true) unmet.push({ kind: "graduation", blocker: windowLabel(facts.graduation), caps: meets === false });
  }
  if (facts.citizenship) {
    const meets =
      candidate.citizenship === null
        ? null
        : candidate.citizenship === "citizen" || (facts.citizenship === "citizen_or_pr" && candidate.citizenship === "permanent_resident");
    if (meets !== true)
      unmet.push({
        kind: "citizenship",
        blocker: facts.citizenship === "citizen" ? "Australian citizens only" : "Australian citizens or permanent residents only",
        caps: meets === false,
      });
  }
  for (const key of facts.credentials ?? []) {
    const label = CREDENTIAL_BLOCKERS[key];
    if (label && !candidate.credentials.has(key)) unmet.push({ kind: "credential", blocker: label, caps: !UNSTATED.has(key) });
  }
  return { level: levelFit(facts.seniority, candidate.level), unmet };
}

// The blockers the matches list shows for a graded job: at most two hard requirements the profile doesn't show it meets.
export function blockers(check: FactCheck, max = 2): string[] {
  return check.unmet.slice(0, max).map((unmet) => unmet.blocker);
}

function levelFit(seniority: Seniority | undefined, level: Level): FactCheck["level"] {
  if (!seniority) return null;
  const [low, high] = SENIORITY_LEVELS[seniority];
  const at = LEVELS.indexOf(level);
  if (at < low) return low - at;
  return at > high ? "below" : "fits";
}

// Whether a graduation year falls in the window: null when there's no year to tell. A student is in their final year
// when they graduate this year or next, and their penultimate the year after, as programs that hire for next year ask
// for both.
function meetsWindow(window: GraduationWindow, year: number | null, now: Date): boolean | null {
  if (year === null) return null;
  const thisYear = now.getFullYear();
  const ahead = year - thisYear;
  return (
    (window.from !== undefined && window.to !== undefined && year >= window.from && year <= window.to) ||
    (window.penultimate === true && ahead >= 1 && ahead <= 2) ||
    (window.finalYear === true && ahead >= 0 && ahead <= 1) ||
    (window.recentYears !== undefined && year <= thisYear && year >= thisYear - window.recentYears)
  );
}

function windowLabel(window: GraduationWindow): string {
  if (window.from !== undefined && window.to !== undefined)
    return window.from === window.to ? `For ${window.from} graduates` : `For ${window.from}–${window.to} graduates`;
  const students =
    window.penultimate && window.finalYear
      ? "penultimate or final-year students"
      : window.penultimate
        ? "penultimate-year students"
        : window.finalYear
          ? "final-year students"
          : "";
  if (students && window.recentYears !== undefined) return `For ${students} or recent graduates`;
  return students ? `For ${students}` : "For recent graduates";
}

// Checks (police, Working with Children, NDIS) an employer arranges or a candidate gets in days are no blockers.
const CREDENTIAL_BLOCKERS: Partial<Record<Credential, string>> = {
  ahpra: "Needs AHPRA registration",
  cpa_ca: "Needs CPA or CA",
  electrical_licence: "Needs an electrical licence",
  white_card: "Needs a White Card",
  driver_licence: "Needs a driver licence",
  forklift_licence: "Needs a forklift licence",
  rsa: "Needs an RSA",
  teacher_registration: "Needs teacher registration",
  practising_certificate: "Needs a practising certificate",
  security_clearance: "Needs a security clearance",
};
