import { createHash } from "node:crypto";
import { documentText } from "../../ai/embeddings/texts.js";
import { isRecord } from "../boards/shared/http.js";
import { cleanAd } from "./adSections.js";
import { jobFacts } from "./jobFacts.js";
import { AD_TEXT_KEYS } from "./jobDescription.js";

// The text a job's content embedding is made from: its title with its cleaned ad (raw_data.ad, cleanAd), as a
// document. Null for a job with no ad.
export function contentText(title: string, raw: unknown): string | null {
  const ad = isRecord(raw) && typeof raw.ad === "string" ? raw.ad : null;
  return ad ? documentText(title, ad) : null;
}

export function contentKey(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// The job's board data with what's read from it as it's saved: its facts; its cleaned ad, null when it has none; and
// the key of its content when it has an ad. Jobs with the same key share one content embedding. repeated: the
// paragraphs its company repeats across its ads (repeatedParagraphs), which its cleaned ad leaves out.
export function withReadFacts(title: string, raw: Record<string, unknown>, repeated?: ReadonlySet<string>): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, ...board } = raw;
  const ad = cleanAd(board, repeated);
  const read = { ...board, facts: jobFacts(title, board), ad };
  const text = contentText(title, read);
  return text ? { ...read, content_key: contentKey(text) } : read;
}

// What a saved job keeps of its board data: its ad's text, what was read from it (facts, ad, content_key) and its
// source. Everything else (metadata, places, closing dates) is read before it's saved.
const STORED_KEYS = new Set<string>([...AD_TEXT_KEYS, "facts", "ad", "content_key", "source"]);

export function storedRaw(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).filter(([key]) => STORED_KEYS.has(key)));
}
