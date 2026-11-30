import { fetchJobs as fetchAshbyJobs } from './boards/ashby.js';
import { fetchJobs as fetchGreenhouseJobs } from './boards/greenhouse.js';
import { fetchJobs as fetchLeverJobs } from './boards/lever.js';
import { fetchDescription as fetchWorkdayDescription, fetchJobs as fetchWorkdayJobs } from './boards/workday.js';
import { fetchJobs as fetchWorkableJobs } from './boards/workable.js';
import { fetchJobs as fetchTeamtailorJobs } from './boards/teamtailor.js';
import { fetchDescription as fetchBambooHrDescription, fetchJobs as fetchBambooHrJobs } from './boards/bamboohr.js';
import type { FetchDescriptionResult, FetchJobsResult, JobBoard } from './shared/http.js';

export type { AtsJob, JobBoard } from './shared/http.js';

export function fetchJobs(
  jobBoard: JobBoard,
  companyBoardId: string,
): Promise<FetchJobsResult> {
  switch (jobBoard) {
    case 'greenhouse':
      return fetchGreenhouseJobs(companyBoardId);
    case 'lever':
      return fetchLeverJobs(companyBoardId);
    case 'ashby':
      return fetchAshbyJobs(companyBoardId);
    case 'workday':
      return fetchWorkdayJobs(companyBoardId);
    case 'workable':
      return fetchWorkableJobs(companyBoardId);
    case 'teamtailor':
      return fetchTeamtailorJobs(companyBoardId);
    case 'bamboohr':
      return fetchBambooHrJobs(companyBoardId);
    default: {
      const unknownBoard: never = jobBoard;
      return Promise.resolve({ ok: false, reason: `unsupported job board: ${String(unknownBoard)}` });
    }
  }
}

// Boards whose listing has no descriptions, so each job's is fetched from its own page and kept in raw_data.description.
export const DESCRIPTION_BOARDS = ['workday', 'bamboohr'] as const;
export type DescriptionBoard = (typeof DESCRIPTION_BOARDS)[number];

export function hasSeparateDescriptions(jobBoard: JobBoard): jobBoard is DescriptionBoard {
  return (DESCRIPTION_BOARDS as readonly JobBoard[]).includes(jobBoard);
}

export function fetchDescription(
  jobBoard: DescriptionBoard,
  companyBoardId: string,
  boardJobId: string,
): Promise<FetchDescriptionResult> {
  return jobBoard === 'workday'
    ? fetchWorkdayDescription(companyBoardId, boardJobId)
    : fetchBambooHrDescription(companyBoardId, boardJobId);
}
