import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../database/queries/titleSynonyms.js";
import { jobDescription } from "../jobs/ingest/jobDescription.js";

interface KeyedJob {
  title: string;
  company_name: string;
  city: string | null;
  state: string | null;
  raw_data: unknown;
}

// Lines that differ between copies of one ad posted in several places: where it is, the roster, part-time or casual,
// and the pay.
const PLACE_LINE =
  /^\W*(job |work |primary |site )?(location|locations|suburb|region|area|based|roster|rostered|availability|available|hours|work hours|working hours|shifts?|days|schedule|employment (status|type)|job type|work type|contract type|status|position type|salary|remuneration|pay|pay rate|rate|wage|package|classification|award)\b\s*[:：|-]/i;
const STATUS_LINE =
  /^\W*(permanent|casual|full[- ]?time|part[- ]?time|fixed[- ]?term|temporary|contract|maximum term|ongoing)\b[^.]{0,80}$/i;
const PAY_LINE = /\$\s?\d|\b\d+(\.\d+)?\s?(k|p\/?h|p\/?hr|per hour|ph|an hour)\b|\bsuper(annuation)?\b.*\+|\+\s*super\b/i;

// The text that decides a score: the ad without the lines that differ between its copies, and without the job's own
// city and state wherever they're named.
export function scoringText(job: KeyedJob): string {
  const places = [job.city, job.state].filter((place): place is string => !!place?.trim()).map(escape);
  const placeNames = places.length > 0 ? new RegExp(`\\b(${places.join("|")})\\b`, "gi") : null;
  const lines = jobDescription(job.raw_data, Infinity)
    .split("\n")
    .filter((line) => !PLACE_LINE.test(line) && !STATUS_LINE.test(line) && !PAY_LINE.test(line))
    .map((line) => (placeNames ? line.replace(placeNames, " ") : line));
  return squash(lines.join("\n"));
}

// One key for postings Gemini would score the same: the same company, title and ad, wherever and however they're
// offered. Postings sharing a key are scored once.
export function scoringKey(job: KeyedJob): string {
  const places = [job.city, job.state].filter((place): place is string => !!place?.trim()).map(escape);
  const title = places.length > 0 ? job.title.replace(new RegExp(`\\b(${places.join("|")})\\b`, "gi"), " ") : job.title;
  return createHash("sha256")
    .update(JSON.stringify([squash(job.company_name), squash(normaliseTitle(title)), scoringText(job)]))
    .digest("hex")
    .slice(0, 32);
}

const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const escape = (text: string) => text.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
