import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { documentText } from "../../ai/embeddings/texts.js";
import { jobSummaryText, titleField, titleWords } from "../../matching/signals.js";
import { isRecord } from "../boards/shared/http.js";
import { cleanAd } from "./adSections.js";
import { jobFacts } from "./jobFacts.js";
import { AD_TEXT_KEYS } from "./jobDescription.js";

// The version of the rules that read a job as it's saved (withReadFacts and what it calls: facts, pay, the cleaned ad,
// title signals). Ingest saves a job again only when what's fetched changes, so a change to these rules bumps this, and
// the next run saves every job again, read by the new rules.
export const READ_VERSION = 4;

// The text a job's content embedding is made from: its title with its cleaned ad (raw_data.ad, cleanAd), as a
// document. Null for a job with no ad.
export function contentText(title: string, raw: unknown): string | null {
  const ad = isRecord(raw) && typeof raw.ad === "string" ? raw.ad : null;
  return ad ? documentText(title, ad) : null;
}

export function contentKey(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// What the rules read from a job's title and ad text (board: its board data, or a saved job's raw_data, which keeps the
// ad text): its facts, and its title's words and field and its summary. Saving a job reads these; so does reading the
// saved jobs again after the rules change (maintenance/rereadJobs.ts).
export function readFromTitleAndAd(title: string, board: Record<string, unknown>, employmentType: string | null) {
  const facts = jobFacts(title, board, employmentType);
  const normalised = normaliseTitle(title);
  return {
    facts,
    title_words: titleWords(normalised),
    title_field: titleField(normalised),
    summary: jobSummaryText(normalised, facts),
  };
}

export interface SavedJob {
  id: string;
  title: string;
  employment_type: string | null;
  raw_data: Record<string, unknown>;
}

const READ_KEYS = ["facts", "title_words", "title_field", "summary"] as const;

// What reading a saved job again with the current rules changes in its raw_data, or null when nothing does.
export function changesOnRereading(job: SavedJob): Record<string, unknown> | null {
  const read = readFromTitleAndAd(job.title, job.raw_data, job.employment_type);
  const changed = READ_KEYS.filter((key) => JSON.stringify(read[key]) !== JSON.stringify(job.raw_data[key] ?? null));
  return changed.length === 0 ? null : Object.fromEntries(changed.map((key) => [key, read[key]]));
}

// The job's board data with what's read from it as it's saved: its facts; its cleaned ad, null when it has none; the
// key of its content when it has an ad (jobs with the same key share one content embedding); and its title's words and
// field and its summary (signals.ts), which the match model reads (jobs with the same summary share one summary
// embedding). employmentType: its job type (metadata.ts), which gives a stage its title doesn't. repeated: the paragraphs
// its company repeats across its ads (repeatedParagraphs), which its cleaned ad leaves out.
export function withReadFacts(
  title: string,
  raw: Record<string, unknown>,
  { employmentType = null, repeated }: { employmentType?: string | null; repeated?: ReadonlySet<string> } = {},
): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, title_words: _words, title_field: _field, summary: _summary, ...board } = raw;
  const read = { ...board, ...readFromTitleAndAd(title, board, employmentType), ad: cleanAd(board, repeated) };
  const text = contentText(title, read);
  return text ? { ...read, content_key: contentKey(text) } : read;
}

// What a saved job keeps of its board data: its ad's text and what was read from it (facts, ad, content_key, title_words,
// title_field, summary). Everything else (metadata, places, closing dates) is read before it's saved.
const STORED_KEYS = new Set<string>([...AD_TEXT_KEYS, "facts", "ad", "content_key", "title_words", "title_field", "summary"]);

export function storedRaw(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).filter(([key]) => STORED_KEYS.has(key)));
}
