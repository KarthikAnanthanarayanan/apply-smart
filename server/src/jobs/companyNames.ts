import type { JobBoard } from "./boards/shared/http.js";
import type { FetchJobsResult } from "./boards/shared/http.js";

interface NamedBoard {
  job_board: JobBoard;
  company_board_id: string;
}

// A legal form at the end of a name ("Pty Ltd", "Pty. Limited", "Ltd", "Inc.", "LLC", "P/L"), and a country or region
// in brackets or after a dash ("(Australia)", "- ANZ"). "Australia" as a word of the name stays: Tennis Australia,
// Commonwealth Bank of Australia, Bellroy Australia.
const LEGAL_SUFFIX = /[\s,]+(?:pty\.?\s*(?:ltd\.?|limited)|proprietary\s+limited|p\/l|limited|ltd\.?|inc\.?|incorporated|llc|plc)$/i;
const REGION_SUFFIX =
  /\s*(?:\(\s*(?:australia(?:\s*(?:&|and)\s*new\s*zealand)?|aust|au|anz|apac)\s*\)|\s[-\u2013\u2014]\s*(?:australia|au|anz))$/i;

// A company's name as a card shows it: on one line, without its legal form or a bracketed region ("Atlassian Pty Ltd
// (Australia)" -> "Atlassian"). A name that is nothing else stays as it is.
export function normaliseCompanyName(name: string): string {
  let tidied = name.replace(/\s+/g, " ").trim();
  for (let before = ""; before !== tidied; ) {
    before = tidied;
    tidied = tidied
      .replace(LEGAL_SUFFIX, "")
      .replace(REGION_SUFFIX, "")
      .replace(/[\s,]+$/, "");
  }
  return tidied || name.trim();
}

// A company's name: the name its board gives, else its board id tidied.
export function companyNameFor(candidate: NamedBoard, result: FetchJobsResult): string {
  const given = result.ok && result.companyName ? normaliseCompanyName(result.companyName) : "";
  return given || tidyName(candidate.job_board, candidate.company_board_id);
}

// The name the sync should save, or null to keep the current one. A placeholder name (the board id, or its tidied form)
// is replaced by the name the board gives; any other name only loses a legal form or bracketed region
// (normaliseCompanyName): a name set by the backfill, the audit or by hand otherwise stays.
export function renamedTo(company: NamedBoard & { name: string }, result: FetchJobsResult): string | null {
  const given = result.ok && result.companyName ? normaliseCompanyName(result.companyName) : "";
  const next = isPlaceholderName(company) && given ? given : normaliseCompanyName(company.name);
  return next === company.name ? null : next;
}

export function isPlaceholderName(company: NamedBoard & { name: string }): boolean {
  return company.name === company.company_board_id || company.name === tidyName(company.job_board, company.company_board_id);
}

// The board id as a name: "fulton_hogan" -> "Fulton Hogan", "nvidia.wd5/NVIDIAExternalCareerSite" -> "Nvidia".
export function tidyName(jobBoard: JobBoard, companyBoardId: string): string {
  const id = jobBoard === "workday" ? companyBoardId.split(".")[0]! : companyBoardId;
  return id
    .replace(/[-_]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}
