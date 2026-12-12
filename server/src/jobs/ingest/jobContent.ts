import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { documentText } from "../../ai/embeddings/texts.js";
import { jobSummaryText, jobTitleText } from "../../matching/signals.js";
import { cleanAd } from "./adSections.js";
import { jobFacts } from "./jobFacts.js";
import { AD_TEXT_KEYS } from "./jobDescription.js";

const STORED_KEYS = new Set<string>([...AD_TEXT_KEYS, "facts", "ad", "content_key", "summary", "clean_title"]);

// Basically rewrites the whole raw_data JSON blob for new and changed jobs
export function storedRaw(
  title: string,
  raw: Record<string, unknown>,
  { employmentType = null, repeated }: { employmentType?: string | null; repeated?: ReadonlySet<string> } = {},
): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, summary: _summary, clean_title: _title, ...board } = raw;
  const ad = cleanAd(board, repeated); // takes away boilerplate info
  const read = {
    ...board,
    ...readFromTitleAndAd(title, board, employmentType),
    ad,
    ...(ad ? { content_key: createHash("sha256").update(documentText(title, ad)).digest("hex") } : {}),
  };
  return Object.fromEntries(Object.entries(read).filter(([key]) => STORED_KEYS.has(key)));
}

// Again, rewrites everyhting after the jobAd has boilerplate remopved
function readFromTitleAndAd(title: string, board: Record<string, unknown>, employmentType: string | null) {
  const facts = jobFacts(title, board, employmentType);
  const normalised = normaliseTitle(title);
  return { facts, summary: jobSummaryText(normalised, facts), clean_title: jobTitleText(normalised, facts) };
}
