import { fetchJobs as fetchAshbyJobs } from "./ashby.js";
import { fetchJobs as fetchGreenhouseJobs } from "./greenhouse.js";
import { fetchJobs as fetchLeverJobs } from "./lever.js";
import { fetchDescription as fetchWorkdayDescription, fetchJobs as fetchWorkdayJobs } from "./workday.js";
import { fetchJobs as fetchWorkableJobs } from "./workable.js";
import { fetchJobs as fetchTeamtailorJobs } from "./teamtailor.js";
import { fetchDescription as fetchBambooHrDescription, fetchJobs as fetchBambooHrJobs } from "./bamboohr.js";
import { fetchDescription as fetchSmartRecruitersDescription, fetchJobs as fetchSmartRecruitersJobs } from "./smartrecruiters.js";
import { fetchDescription as fetchRipplingDescription, fetchJobs as fetchRipplingJobs } from "./rippling.js";
import { fetchDescription as fetchJobAdderDescription, fetchJobs as fetchJobAdderJobs } from "./jobadder.js";
import { fetchDescription as fetchPageUpDescription, fetchJobs as fetchPageUpJobs } from "./pageup.js";
import { fetchDescription as fetchOracleDescription, fetchJobs as fetchOracleJobs } from "./oracle.js";
import { fetchJobs as fetchProspleJobs } from "./prosple.js";
import type { FetchDescriptionResult, FetchJobsResult, JobBoard } from "./shared/http.js";
import { errorMessage } from "../../shared/errors.js";

// A fetcher that throws on a board's unexpected data (a malformed URL in it...) fails that board's fetch like any other
// failure, instead of the whole sync or discovery run.
export async function fetchJobs(jobBoard: JobBoard, companyBoardId: string): Promise<FetchJobsResult> {
  try {
    return await fetchFrom(jobBoard, companyBoardId);
  } catch (err) {
    return { ok: false, reason: `the fetcher failed: ${errorMessage(err)}` };
  }
}

function fetchFrom(jobBoard: JobBoard, companyBoardId: string): Promise<FetchJobsResult> {
  switch (jobBoard) {
    case "greenhouse":
      return fetchGreenhouseJobs(companyBoardId);
    case "lever":
      return fetchLeverJobs(companyBoardId);
    case "ashby":
      return fetchAshbyJobs(companyBoardId);
    case "workday":
      return fetchWorkdayJobs(companyBoardId);
    case "workable":
      return fetchWorkableJobs(companyBoardId);
    case "teamtailor":
      return fetchTeamtailorJobs(companyBoardId);
    case "bamboohr":
      return fetchBambooHrJobs(companyBoardId);
    case "smartrecruiters":
      return fetchSmartRecruitersJobs(companyBoardId);
    case "rippling":
      return fetchRipplingJobs(companyBoardId);
    case "jobadder":
      return fetchJobAdderJobs(companyBoardId);
    case "pageup":
      return fetchPageUpJobs(companyBoardId);
    case "oracle":
      return fetchOracleJobs(companyBoardId);
    case "prosple":
      return fetchProspleJobs(companyBoardId);
    default: {
      const unknownBoard: never = jobBoard;
      return Promise.resolve({ ok: false, reason: `unsupported job board: ${String(unknownBoard)}` });
    }
  }
}

// Boards whose listing has no descriptions, so each job's is fetched from its own page and kept in raw_data.description.
const DESCRIPTION_BOARDS = ["workday", "bamboohr", "smartrecruiters", "rippling", "jobadder", "pageup", "oracle"] as const;
export type DescriptionBoard = (typeof DESCRIPTION_BOARDS)[number];

export function hasSeparateDescriptions(jobBoard: JobBoard): jobBoard is DescriptionBoard {
  return (DESCRIPTION_BOARDS as readonly JobBoard[]).includes(jobBoard);
}

const DESCRIPTION_FETCHERS: Record<DescriptionBoard, (companyBoardId: string, boardJobId: string) => Promise<FetchDescriptionResult>> = {
  workday: fetchWorkdayDescription,
  bamboohr: fetchBambooHrDescription,
  jobadder: fetchJobAdderDescription,
  rippling: fetchRipplingDescription,
  smartrecruiters: fetchSmartRecruitersDescription,
  pageup: (companyBoardId, boardJobId) => fetchPageUpDescription(companyBoardId, boardJobId),
  oracle: (companyBoardId, boardJobId) => fetchOracleDescription(companyBoardId, boardJobId),
};

export function fetchDescription(jobBoard: DescriptionBoard, companyBoardId: string, boardJobId: string): Promise<FetchDescriptionResult> {
  return DESCRIPTION_FETCHERS[jobBoard](companyBoardId, boardJobId);
}
