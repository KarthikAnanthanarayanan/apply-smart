import type { EmploymentType, Job, WorkMode } from "../../api/jobs";
import { EMPLOYMENT, WORK_MODE } from "../../lib/jobText";

// Filters only hide jobs: they never change a score, since where or how someone works is their call, not the match's.
// They aren't saved: a reload starts with none on.
export const STATES = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "ACT", "NT"] as const;
export type StateCode = (typeof STATES)[number];
const STATE_NAMES: Record<StateCode, string> = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
};
export const MODES = Object.keys(WORK_MODE) as WorkMode[];
export const TYPES: EmploymentType[] = ["full_time", "part_time", "casual", "contract", "internship", "graduate"];

export interface Filters {
  where: StateCode[];
  mode: WorkMode[];
  type: EmploymentType[];
}
export type FilterGroup = keyof Filters;

export const NO_FILTERS: Filters = { where: [], mode: [], type: [] };

export const GROUP_LABEL: Record<FilterGroup, string> = { where: "Location", mode: "Work mode", type: "Job type" };

export function optionLabel(group: FilterGroup, value: string): string {
  if (group === "mode") return WORK_MODE[value as WorkMode];
  if (group === "type") return EMPLOYMENT[value as EmploymentType];
  return value;
}

export function filterCount(filters: Filters): number {
  return filters.where.length + filters.mode.length + filters.type.length;
}

// The same filters always give the same key, whatever order they were picked in.
export function filterKey(filters: Filters): string {
  return [filters.where, filters.mode, filters.type].map((values) => [...values].sort().join(",")).join(";");
}

export function toggled(filters: Filters, group: FilterGroup, value: string): Filters {
  const values = filters[group] as string[];
  return { ...filters, [group]: values.includes(value) ? values.filter((v) => v !== value) : [...values, value] };
}

// The rule the server's job_passes uses too: any value within a group, every group across them. A remote job passes
// every location, since it can be done from anywhere; otherwise a state is in the job's location ("Sydney NSW +3"), or
// is its state when the location names no town ("Queensland").
export function passesFilters(job: Job, filters: Filters): boolean {
  const { where, mode, type } = filters;
  const inState = (code: StateCode) => new RegExp(`\\b${code}\\b`).test(job.location ?? "") || job.state === STATE_NAMES[code];
  return (
    (!where.length || job.workMode === "remote" || where.some(inState)) &&
    (!mode.length || (!!job.workMode && mode.includes(job.workMode))) &&
    (!type.length || (!!job.employmentType && type.includes(job.employmentType)))
  );
}

// The query string the server reads them from (server/src/jobs/search/filters.ts).
export function addFilterParams(params: URLSearchParams, filters: Filters): void {
  for (const code of filters.where) params.append("state", code);
  for (const mode of filters.mode) params.append("mode", mode);
  for (const type of filters.type) params.append("type", type);
}
