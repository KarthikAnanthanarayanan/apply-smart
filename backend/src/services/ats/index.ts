import { fetchJobs as fetchAshbyJobs } from './ashby.js';
import { fetchJobs as fetchGreenhouseJobs } from './greenhouse.js';
import { fetchJobs as fetchLeverJobs } from './lever.js';
import { fetchJobs as fetchWorkdayJobs } from './workday.js';
import { fetchJobs as fetchWorkableJobs } from './workable.js';
import { fetchJobs as fetchTeamtailorJobs } from './teamtailor.js';
import { fetchJobs as fetchBambooHrJobs } from './bamboohr.js';
import type { FetchJobsResult, JobBoard } from './http.js';

export type { AtsJob, JobBoard } from './http.js';

export function fetchJobs(
  jobBoard: JobBoard,
  companyBoardId: string,
  ingestedAt: string,
): Promise<FetchJobsResult> {
  switch (jobBoard) {
    case 'greenhouse':
      return fetchGreenhouseJobs(companyBoardId, ingestedAt);
    case 'lever':
      return fetchLeverJobs(companyBoardId, ingestedAt);
    case 'ashby':
      return fetchAshbyJobs(companyBoardId, ingestedAt);
    case 'workday':
      return fetchWorkdayJobs(companyBoardId, ingestedAt);
    case 'workable':
      return fetchWorkableJobs(companyBoardId, ingestedAt);
    case 'teamtailor':
      return fetchTeamtailorJobs(companyBoardId, ingestedAt);
    case 'bamboohr':
      return fetchBambooHrJobs(companyBoardId, ingestedAt);
    default: {
      const unknownBoard: never = jobBoard;
      return Promise.resolve({ ok: false, reason: `unsupported job board: ${String(unknownBoard)}` });
    }
  }
}
