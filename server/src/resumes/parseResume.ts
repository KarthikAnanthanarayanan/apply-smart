import {
  deleteOlderResumes,
  deleteResumeFile,
  downloadResumeFile,
  loadLatestResume,
  loadResume,
  markResumeFailed,
  saveParsedProfile,
  type ResumeRow,
} from "../../../database/queries/resumes.js";
import { buildResumeParsingInstruction } from "../ai/prompts/resumeParsing.js";
import { baseTitle } from "../jobs/ingest/baseTitle.js";
import { personStage } from "../matching/factChecks.js";
import { GeminiDailyQuotaError, GeminiRefusedError } from "../ai/llm/client/errors.js";
import { FairLine, type Requester } from "../ai/llm/client/fairLine.js";
import { generateStructured } from "../ai/llm/structured.js";
import { detectFormat, extractTextIsolated, READERS } from "./extractText.js";
import { ParsedResumeSchema, type ResumeProfile } from "./profile.js";
import { summaryNamesCandidate, withoutCandidate } from "./summary.js";
import type { ParseResumeData } from "./resumes.js";
import { UNSUPPORTED_FILE } from "./uploadResume.js";
import { errorMessage } from "../shared/errors.js";
import { retrySave } from "../shared/retrySave.js";

const MIN_TEXT_CHARS = 200; // less than this is a scanned or image-only resume
const MAX_TEXT_CHARS = 30_000; // about 10 pages, keeps one Gemini request small

// Sentinels!
const SCANNED_FILE = "No text was found in the file. Upload a resume with selectable text, not a scan.";
const GEMINI_FAILED = "We couldn't read your resume just now. Please upload it again.";
const SUPERSEDED = "A newer resume was uploaded.";
const NOT_A_RESUME = "This doesn't look like a resume. Upload one with your experience, education or skills.";
const FILE_GONE = "We couldn't find the file. Please upload it again.";
class UnparseableResume extends Error {}

// Files read at once, one per reader thread of up to 256 MB (extractTextIsolated): reading a file takes a few
// milliseconds once its thread is up, so many uploads at once queue here briefly, the user's first upload first.
const MAX_READING_AT_ONCE = READERS;
const reading = new FairLine(() => ({ maxInFlight: MAX_READING_AT_ONCE, perWindow: Number.MAX_SAFE_INTEGER }));

// Resumes this process has already asked Gemini to read: asking again (pg-boss retrying the job) is a retry, which
// waits behind first uploads. Forgotten once the resume is parsed or has failed for good.
const askedBefore = new Set<string>();

export const parseDeps = {
  loadResume,
  loadLatestResume,
  downloadResumeFile,
  markResumeFailed,
  saveParsedProfile,
  deleteOlderResumes,
  deleteResumeFile,
  extractText: extractTextIsolated,
  readProfile: (contents: string, requester: Requester) => readProfile(contents, generateStructured, requester),
};

// Parses a resume and validates
export async function parseResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  { userId, resumeId, reparse }: ParseResumeData,
  lastAttempt: boolean,
  deps = parseDeps,
): Promise<void> {
  const resume = await deps.loadResume(resumeId);
  if (!resume || resume.parse_status !== "parsing") {
    console.log(`resume ${resumeId}: deleted or already parsed, skipping`);
    return;
  }
  if (await supersede(queueParse, resume, deps)) return; // true is for concurrent cases where the current new resume has already been superseded with another one atm

  let profile;
  try {
    const text = await reading.run({ key: userId }, () => readResume(resume, deps));
    const requester = { key: userId, again: reparse === true || askedBefore.has(resume.id) };
    askedBefore.add(resume.id);
    profile = await deps.readProfile(`Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`, requester);
  } catch (err) {
    if (err instanceof UnparseableResume) {
      await deps.markResumeFailed(resume.id, err.message);
      await deleteFile(resume, deps);
      return;
    }
    if (!(await deps.loadResume(resume.id))) {
      askedBefore.delete(resume.id);
      console.log(`resume ${resume.id}: deleted while it was being parsed`);
      await deleteFile(resume, deps);
      return;
    }
    // Neither a retry within the day nor a pg-boss retry gets past every model refusing (the fallback included) or
    // the daily quota, so the user is told now instead of after every retry fails.
    const refused = err instanceof GeminiDailyQuotaError || err instanceof GeminiRefusedError;
    if (lastAttempt || refused) {
      askedBefore.delete(resume.id);
      await deps.markResumeFailed(resume.id, GEMINI_FAILED);
      await deleteFile(resume, deps);
    }
    if (refused) return;
    throw err;
  }
  askedBefore.delete(resume.id);

  if (await supersede(queueParse, resume, deps)) return;
  const saved = await retrySave(() => deps.saveParsedProfile(resume.id, profile));
  if (!saved) {
    console.log(`resume ${resume.id}: deleted while it was being parsed`);
    await deleteFile(resume, deps);
    return;
  }
  await deleteFile(resume, deps);
  await deps.deleteOlderResumes(resume);
  console.log(`user ${userId}: resume ${resume.id} parsed`);
}

// A resume's file is needed only while it parses: it's deleted as soon as the parse is saved, or the resume fails for
// good, is replaced by a newer upload or is deleted. Only the parse is kept, and the file's path for its name.
async function deleteFile(resume: ResumeRow, deps: typeof parseDeps): Promise<void> {
  await retrySave(() => deps.deleteResumeFile(resume)).catch((err) =>
    console.error(`resume ${resume.id}: deleting its file failed: ${errorMessage(err)}`),
  );
}

// Asks Gemini once more when the summary names the candidate (behind first tries, as a retry). If that one does too,
// the sentences that do are dropped.
export async function readProfile(
  contents: string,
  generate: typeof generateStructured = generateStructured,
  requester?: Requester,
): Promise<ResumeProfile> {
  const now = new Date();
  const instruction = buildResumeParsingInstruction(now);
  let parsed = await generate(ParsedResumeSchema, instruction, contents, { requester });
  if (summaryNamesCandidate(parsed.summary, parsed.candidate_name)) {
    console.warn("resume summary named the candidate, asking again");
    parsed = await generate(ParsedResumeSchema, instruction, contents, {
      requester: requester && { ...requester, again: true },
    });
  }
  const { candidate_name: candidateName, ...profile } = parsed;
  if (summaryNamesCandidate(profile.summary, candidateName)) profile.summary = withoutCandidate(profile.summary, candidateName);
  if (personStage(profile.education, now, profile.level) === "early") profile.suggested_roles = internshipsOnly(profile.suggested_roles);
  return profile;
}

// The roles for a student more than a year from finishing (personStage's early), who is after internships only: a
// plain, graduate or junior title among them becomes its internship ("Graduate Software Engineer" is "Software Engineer
// Intern"), and titles that then read the same are one.
export function internshipsOnly(roles: string[]): string[] {
  const interns = roles.map((role) => {
    if (/\bintern(ship)?s?\b/i.test(role)) return role;
    const lower = role.toLowerCase();
    const base = baseTitle(lower);
    const at = lower.indexOf(base);
    return `${at >= 0 ? role.slice(at, at + base.length) : role} Intern`;
  });
  const seen = new Set<string>();
  return interns.filter((role) => !seen.has(role.toLowerCase()) && seen.add(role.toLowerCase()));
}

async function readResume(resume: ResumeRow, deps: typeof parseDeps): Promise<string> {
  const bytes = await deps.downloadResumeFile(resume.file_path);
  if (!bytes) throw new UnparseableResume(FILE_GONE);

  const format = detectFormat(bytes);
  if (!format) throw new UnparseableResume(UNSUPPORTED_FILE);
  let text: string;
  try {
    text = await deps.extractText(bytes, format);
  } catch (err) {
    throw new UnparseableResume(unreadableFileReason(err));
  }
  if (text.length < MIN_TEXT_CHARS) throw new UnparseableResume(SCANNED_FILE);
  if (!looksLikeResume(text)) throw new UnparseableResume(NOT_A_RESUME);
  return text;
}

// The headings a resume has, at least two of which it names.
const RESUME_SECTIONS: RegExp[] = [
  /\b(work |professional |employment |career |relevant )?(experience|employment|work history|career history)\b/i,
  /\b(education|qualifications|academic|degree|university|tafe|bachelor|diploma|certificate (i|ii|iii|iv)\b)/i,
  /\b(skills|competencies|expertise|technical skills|core skills)\b/i,
  /\b(projects|portfolio)\b/i,
  /\b(summary|profile|objective|about me)\b/i,
  /\b(certifications?|licen[cs]es?|registrations?)\b/i,
  /\b(referees|references)\b/i,
  /\b(volunteer(ing)?|achievements|awards|interests)\b/i,
];
const YEAR = /\b(19[6-9]\d|20[0-4]\d)\b/;
const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|(\+?61|\b0)[2-478](\s?\d){8}\b|linkedin\.com/i;

// Whether a file's text reads as a resume, checked before Gemini is asked to read it: it names at least two of a
// resume's sections and a year, or one section, a year and a way to contact them. An invoice, essay or form doesn't.
export function looksLikeResume(text: string): boolean {
  const sections = RESUME_SECTIONS.filter((section) => section.test(text)).length;
  if (!YEAR.test(text)) return false;
  return sections >= 2 || (sections === 1 && CONTACT.test(text));
}

// When a newer upload exists, marks this one failed and makes sure the newest one is queued.
async function supersede(
  queueParse: (data: ParseResumeData) => Promise<void>,
  resume: ResumeRow,
  deps: typeof parseDeps,
): Promise<boolean> {
  const latest = await deps.loadLatestResume(resume.user_id);
  if (!latest || latest.id === resume.id) return false;
  console.log(`resume ${resume.id}: replaced by newer upload ${latest.id}, discarding`);
  await deps.markResumeFailed(resume.id, SUPERSEDED);
  await deleteFile(resume, deps);
  if (latest.parse_status === "parsing")
    await queueParse({
      userId: resume.user_id,
      resumeId: latest.id,
    });
  return true;
}

const READER_REASONS = [/^reading it took longer than/, /^it needed too much memory$/, /^the reader stopped/, /^The file/];

export function unreadableFileReason(err: unknown): string {
  const reason = errorMessage(err);
  if (READER_REASONS.some((pattern) => pattern.test(reason))) return `The file couldn't be read: ${reason}`;
  console.warn(`resume text extraction failed: ${reason}`);
  return "The file couldn't be read.";
}
