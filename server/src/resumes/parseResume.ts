import type { PgBoss } from "pg-boss";
import { supabase } from "../../../database/queries/client.js";
import { RESUME_PARSING_INSTRUCTION } from "../prompts/resumeParsing.js";
import { embedResume } from "../embeddings/embeddings.js";
import { isDailyQuotaError } from "../services/gemini/client.js";
import { generateStructured } from "../services/gemini/structured.js";
import { detectFormat, extractText } from "../services/resume/extractText.js";
import { ResumeProfileSchema } from "../services/resume/profile.js";
import {
  BUCKET,
  deleteOlderResumes,
  loadLatestResume,
  loadResume,
  queueResumeParse,
  type ParseResumeData,
  type ResumeRow,
} from "./resumes.js";
import { UNSUPPORTED_FILE } from "./uploadResume.js";

const MIN_TEXT_CHARS = 200; // less than this is a scanned or image-only resume
const MAX_TEXT_CHARS = 30_000; // about 10 pages, keeps one Gemini request small

// Sentinels!
const SCANNED_FILE =
  "No text was found in the file. Upload a resume with selectable text, not a scan.";
const GEMINI_FAILED =
  "We couldn't read your resume just now. Please upload it again.";
const SUPERSEDED = "A newer resume was uploaded.";
class UnparseableResume extends Error {}

// Parses a resume and validates
export async function parseResume(
  boss: PgBoss,
  { userId, resumeId }: ParseResumeData,
  lastAttempt: boolean,
): Promise<void> {
  const resume = await loadResume({ id: resumeId });
  if (!resume || resume.parse_status !== "parsing") {
    console.log(`resume ${resumeId}: deleted or already parsed, skipping`);
    return;
  }
  if (await supersede(boss, resume)) return; // true is for concurrent cases where the current new resume has already been superseded with another one atm

  let profile;
  try {
    const text = await readResume(resume);
    profile = await generateStructured(
      ResumeProfileSchema,
      RESUME_PARSING_INSTRUCTION,
      `Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`,
    );
  } catch (err) {
    if (err instanceof UnparseableResume) {
      await markFailed(resume.id, err.message);
      return;
    }
    // No retry gets past the daily quota, so the user is told now instead of after every retry fails.
    if (lastAttempt || isDailyQuotaError(err)) await markFailed(resume.id, GEMINI_FAILED);
    if (isDailyQuotaError(err)) return;
    throw err;
  }

  if (await supersede(boss, resume)) return;
  const { data: saved, error } = await supabase
    .from("resumes")
    .update({
      gemini_profile: profile,
      parse_status: "ready",
      parse_error: null,
    })
    .eq("id", resume.id)
    .eq("parse_status", "parsing")
    .select("id");
  if (error) throw new Error(`Could not save parsed resume: ${error.message}`);
  if (saved.length === 0) {
    console.log(`resume ${resume.id}: deleted while it was being parsed`);
    return;
  }
  await deleteOlderResumes(resume);
  console.log(`user ${userId}: resume ${resume.id} parsed`);

  // The parse already succeeded, so a failed embedding is left for scoring to retry.
  try {
    await embedResume(resume.id, profile);
  } catch (err) {
    if (!isDailyQuotaError(err))
      console.error(`resume ${resume.id}: embedding failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function readResume(resume: ResumeRow): Promise<string> {
  const { data: file, error } = await supabase.storage
    .from(BUCKET)
    .download(resume.file_path);
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  const bytes = new Uint8Array(await file.arrayBuffer());

  const format = detectFormat(bytes);
  if (!format) throw new UnparseableResume(UNSUPPORTED_FILE);
  let text: string;
  try {
    text = await extractText(bytes, format);
  } catch (err) {
    throw new UnparseableResume(
      `The file couldn't be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (text.length < MIN_TEXT_CHARS) throw new UnparseableResume(SCANNED_FILE);
  return text;
}

// When a newer upload exists, marks this one failed and makes sure the newest one is queued.
async function supersede(boss: PgBoss, resume: ResumeRow): Promise<boolean> {
  const latest = await loadLatestResume(resume.user_id);
  if (!latest || latest.id === resume.id) return false;
  console.log(
    `resume ${resume.id}: replaced by newer upload ${latest.id}, discarding`,
  );
  await markFailed(resume.id, SUPERSEDED);
  if (latest.parse_status === "parsing")
    await queueResumeParse(boss, {
      userId: resume.user_id,
      resumeId: latest.id,
    });
  return true;
}

async function markFailed(resumeId: string, reason: string): Promise<void> {
  const { error } = await supabase
    .from("resumes")
    .update({ parse_status: "failed", parse_error: reason })
    .eq("id", resumeId)
    .eq("parse_status", "parsing");
  if (error) throw new Error(`Could not mark resume failed: ${error.message}`);
}
