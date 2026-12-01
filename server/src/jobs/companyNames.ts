import type { JobBoard } from "./boards/index.js";
import type { FetchJobsResult } from "./boards/shared/http.js";

export interface NamedBoard {
  job_board: JobBoard;
  company_board_id: string;
  nameOverride?: string | null; // from name_overrides, for a saved company whose board gives no usable name
}

// A company's name: its override, then the name its board gives, then its board id tidied.
export function companyNameFor(candidate: NamedBoard, result: FetchJobsResult): string {
  return (
    candidate.nameOverride ||
    (result.ok ? result.companyName : undefined) ||
    tidyName(candidate.job_board, candidate.company_board_id)
  );
}

// The name the sync should save, or null to keep the current one. A board that gives no name leaves it as it is, so a
// name found elsewhere isn't replaced by the tidied board id.
export function renamedTo(company: NamedBoard & { name: string }, result: FetchJobsResult): string | null {
  if (!company.nameOverride && !(result.ok && result.companyName)) return null;
  const name = companyNameFor(company, result);
  return name === company.name ? null : name;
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
