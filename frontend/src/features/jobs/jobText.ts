import type { EmploymentType, WorkMode } from "../../api/jobs";

export const EMPLOYMENT: Record<EmploymentType, string> = {
  internship: "Internship",
  graduate: "Graduate program",
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Fixed-term", // the word for contract, temporary and fixed-term work
  casual: "Casual",
};

export const WORK_MODE: Record<WorkMode, string> = { on_site: "On-site", hybrid: "Hybrid", remote: "Remote" };
