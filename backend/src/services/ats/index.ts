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
