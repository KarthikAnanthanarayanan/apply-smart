import { fetchJobs as fetchAshbyJobs } from "./ashby.js";
import { fetchJobs as fetchGreenhouseJobs } from "./greenhouse.js";
import { fetchJobs as fetchLeverJobs } from "./lever.js";
import { fetchDescription as fetchWorkdayDescription, fetchJobs as fetchWorkdayJobs } from "./workday.js";
import { fetchJobs as fetchWorkableJobs } from "./workable.js";
import { fetchJobs as fetchTeamtailorJobs } from "./teamtailor.js";
import { fetchDescription as fetchBambooHrDescription, fetchJobs as fetchBambooHrJobs } from "./bamboohr.js";
import { fetchJobs as fetchRecruiteeJobs } from "./recruitee.js";
import { fetchDescription as fetchBreezyDescription, fetchJobs as fetchBreezyJobs } from "./breezy.js";
import { fetchJobs as fetchPinpointJobs } from "./pinpoint.js";
import { fetchJobs as fetchPersonioJobs } from "./personio.js";
import { fetchDescription as fetchSmartRecruitersDescription, fetchJobs as fetchSmartRecruitersJobs } from "./smartrecruiters.js";
import { fetchDescription as fetchRipplingDescription, fetchJobs as fetchRipplingJobs } from "./rippling.js";
import { fetchDescription as fetchJobAdderDescription, fetchJobs as fetchJobAdderJobs } from "./jobadder.js";
import { fetchJobs as fetchTikTokJobs } from "./tiktok.js";
import { fetchDescription as fetchPageUpDescription, fetchJobs as fetchPageUpJobs } from "./pageup.js";
import { fetchDescription as fetchOracleDescription, fetchJobs as fetchOracleJobs } from "./oracle.js";
import type { FetchDescriptionResult, FetchJobsResult, JobBoard } from "./shared/http.js";

export function fetchJobs(jobBoard: JobBoard, companyBoardId: string): Promise<FetchJobsResult> {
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
    case "recruitee":
      return fetchRecruiteeJobs(companyBoardId);
    case "breezy":
      return fetchBreezyJobs(companyBoardId);
    case "pinpoint":
      return fetchPinpointJobs(companyBoardId);
    case "personio":
      return fetchPersonioJobs(companyBoardId);
    case "smartrecruiters":
      return fetchSmartRecruitersJobs(companyBoardId);
    case "rippling":
      return fetchRipplingJobs(companyBoardId);
    case "jobadder":
      return fetchJobAdderJobs(companyBoardId);
    case "tiktok":
      return fetchTikTokJobs(companyBoardId);
    case "pageup":
      return fetchPageUpJobs(companyBoardId);
    case "oracle":
      return fetchOracleJobs(companyBoardId);
    case "github_list":
      // A list's roles are matched to employers' ads by ingest (lists/listJobs.ts), not fetched as a board's jobs.
      return Promise.resolve({ ok: false, reason: "a GitHub list is read by fetchListJobs" });
    default: {
      const unknownBoard: never = jobBoard;
      return Promise.resolve({ ok: false, reason: `unsupported job board: ${String(unknownBoard)}` });
    }
  }
}

// Boards whose listing has no descriptions, so each job's is fetched from its own page and kept in raw_data.description.
const DESCRIPTION_BOARDS = ["workday", "bamboohr", "breezy", "smartrecruiters", "rippling", "jobadder", "pageup", "oracle"] as const;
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
  breezy: fetchBreezyDescription,
  pageup: (companyBoardId, boardJobId) => fetchPageUpDescription(companyBoardId, boardJobId),
  oracle: (companyBoardId, boardJobId) => fetchOracleDescription(companyBoardId, boardJobId),
};

export function fetchDescription(jobBoard: DescriptionBoard, companyBoardId: string, boardJobId: string): Promise<FetchDescriptionResult> {
  return DESCRIPTION_FETCHERS[jobBoard](companyBoardId, boardJobId);
}
