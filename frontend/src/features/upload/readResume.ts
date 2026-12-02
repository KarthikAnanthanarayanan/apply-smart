import { ApiError } from "../../api/client";
import { fetchLatestResume, uploadResume, type ResumeStatus } from "../../api/resume";
import { wait } from "../../lib/motion";

const POLL_MS = 1500;
const MAX_POLLS = 120;
const TOO_SLOW = "Reading your resume is taking longer than it should. Please try again.";

export const READING_STEPS = [
  "Reading your resume",
  "Finding your experience and projects",
  "Pulling out your skills",
  "Working out roles that suit you",
];

export async function uploadAndRead(token: string, file: File, stillWanted: () => boolean): Promise<ResumeStatus | null> {
  await uploadResume(token, file);
  let status: ResumeStatus | null = null;
  for (let poll = 0; poll < MAX_POLLS; poll++) {
    await wait(POLL_MS);
    if (!stillWanted()) return null;
    status = await fetchLatestResume(token);
    if (status && status.status !== "parsing") break;
  }
  if (!stillWanted()) return null;
  if (!status || status.status === "parsing") throw new ApiError(TOO_SLOW, 0);
  return status;
}
