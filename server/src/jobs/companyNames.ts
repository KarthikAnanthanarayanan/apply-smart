import type { JobBoard } from "./boards/shared/http.js";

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
