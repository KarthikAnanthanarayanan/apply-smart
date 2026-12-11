import * as ashby from "./ashby.js";
import * as bamboohr from "./bamboohr.js";
import * as greenhouse from "./greenhouse.js";
import * as jobadder from "./jobadder.js";
import * as lever from "./lever.js";
import * as oracle from "./oracle.js";
import * as pageup from "./pageup.js";
import * as prosple from "./prosple.js";
import * as rippling from "./rippling.js";
import * as smartrecruiters from "./smartrecruiters.js";
import * as teamtailor from "./teamtailor.js";
import * as workable from "./workable.js";
import * as workday from "./workday.js";
import type { FetchDescriptionResult, FetchJobsResult, JobBoard } from "./shared/http.js";
import { errorMessage } from "../../shared/errors.js";

const FETCHERS: Record<JobBoard, (companyBoardId: string) => Promise<FetchJobsResult>> = {
  greenhouse: greenhouse.fetchJobs,
  lever: lever.fetchJobs,
  ashby: ashby.fetchJobs,
  workday: workday.fetchJobs,
  workable: workable.fetchJobs,
  teamtailor: teamtailor.fetchJobs,
  bamboohr: bamboohr.fetchJobs,
  smartrecruiters: smartrecruiters.fetchJobs,
  rippling: rippling.fetchJobs,
  jobadder: jobadder.fetchJobs,
  pageup: pageup.fetchJobs,
  oracle: oracle.fetchJobs,
  prosple: prosple.fetchJobs,
};

// A fetcher that throws on a board's unexpected data (a malformed URL in it...) fails that board's fetch like any other
// failure, instead of the whole sync or discovery run.
export async function fetchJobs(jobBoard: JobBoard, companyBoardId: string): Promise<FetchJobsResult> {
  try {
    return await FETCHERS[jobBoard](companyBoardId);
  } catch (err) {
    return { ok: false, reason: `the fetcher failed: ${errorMessage(err)}` };
  }
}

// Boards whose listing has no descriptions, so each job's is fetched from its own page and kept in raw_data.description.
const DESCRIPTION_FETCHERS = {
  workday: workday.fetchDescription,
  bamboohr: bamboohr.fetchDescription,
  jobadder: jobadder.fetchDescription,
  rippling: rippling.fetchDescription,
  smartrecruiters: smartrecruiters.fetchDescription,
  pageup: pageup.fetchDescription,
  oracle: oracle.fetchDescription,
};
export type DescriptionBoard = keyof typeof DESCRIPTION_FETCHERS;

export function hasSeparateDescriptions(jobBoard: JobBoard): jobBoard is DescriptionBoard {
  return Object.hasOwn(DESCRIPTION_FETCHERS, jobBoard);
}

export function fetchDescription(jobBoard: DescriptionBoard, companyBoardId: string, boardJobId: string): Promise<FetchDescriptionResult> {
  return DESCRIPTION_FETCHERS[jobBoard](companyBoardId, boardJobId);
}
