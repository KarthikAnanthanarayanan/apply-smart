import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { documentText } from "../../ai/embeddings/texts.js";
import { jobSummaryText, jobTitleText } from "../../matching/signals.js";
import { cleanAd } from "./adSections.js";
import { jobFacts } from "./jobFacts.js";
import { AD_TEXT_KEYS } from "./jobDescription.js";

const READ_KEYS = ["facts", "summary", "clean_title"] as const; // 3 things worked out from each job
const STORED_KEYS = new Set<string>([...AD_TEXT_KEYS, "facts", "ad", "content_key", "summary", "clean_title"]);

export interface SavedJob {
  id: string;
  title: string;
  employment_type: string | null;
  raw_data: Record<string, unknown>;
}

export function storedRaw(
  title: string,
  raw: Record<string, unknown>,
  { employmentType = null, repeated }: { employmentType?: string | null; repeated?: ReadonlySet<string> } = {},
): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, summary: _summary, clean_title: _title, ...board } = raw;
  const ad = cleanAd(board, repeated);
  const read = {
    ...board,
    ...readFromTitleAndAd(title, board, employmentType),
    ad,
    ...(ad ? { content_key: createHash("sha256").update(documentText(title, ad)).digest("hex") } : {}),
  };
  return Object.fromEntries(Object.entries(read).filter(([key]) => STORED_KEYS.has(key)));
}

export function changesOnRereading(job: SavedJob): Record<string, unknown> | null {
  const read = readFromTitleAndAd(job.title, job.raw_data, job.employment_type);
  const changed = READ_KEYS.filter((key) => JSON.stringify(read[key]) !== JSON.stringify(job.raw_data[key] ?? null));
  return changed.length === 0 ? null : Object.fromEntries(changed.map((key) => [key, read[key]]));
}

function readFromTitleAndAd(title: string, board: Record<string, unknown>, employmentType: string | null) {
  const facts = jobFacts(title, board, employmentType);
  const normalised = normaliseTitle(title);
  return { facts, summary: jobSummaryText(normalised, facts), clean_title: jobTitleText(normalised, facts) };
}
