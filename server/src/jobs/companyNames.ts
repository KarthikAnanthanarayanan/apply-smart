import type { JobBoard } from "./boards/shared/http.js";
import type { FetchJobsResult } from "./boards/shared/http.js";

interface NamedBoard {
  job_board: JobBoard;
  company_board_id: string;
}

// A company's name: the name its board gives, else its board id tidied.
export function companyNameFor(candidate: NamedBoard, result: FetchJobsResult): string {
  return (result.ok ? result.companyName : undefined) || tidyName(candidate.job_board, candidate.company_board_id);
}

// The name the sync should save, or null to keep the current one. Only a placeholder name (the board id, or its tidied
// form) is replaced, and only by a name the board gives: a name set by the backfill, the audit or by hand stays.
export function renamedTo(company: NamedBoard & { name: string }, result: FetchJobsResult): string | null {
  if (!isPlaceholderName(company) || !(result.ok && result.companyName)) return null;
  return result.companyName === company.name ? null : result.companyName;
}

function isPlaceholderName(company: NamedBoard & { name: string }): boolean {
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
