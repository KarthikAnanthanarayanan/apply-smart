import type { EmploymentType, WorkMode } from "../api/jobs";

export const EMPLOYMENT: Record<EmploymentType, string> = {
  internship: "Internship",
  graduate: "Graduate program",
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Fixed-term", // the word for contract, temporary and fixed-term work
  casual: "Casual",
};

export const WORK_MODE: Record<WorkMode, string> = { on_site: "On-site", hybrid: "Hybrid", remote: "Remote" };

// The posted chip: "Today", "1 day ago", "12 days ago" up to 20 days, then weeks up to 8, then "2+ months ago".
// Screen readers hear "Posted" before it.
export function postedText(postedAt: string | null, now: number = Date.now()): string | null {
  if (!postedAt) return null;
  const at = Date.parse(postedAt);
  if (Number.isNaN(at)) return null;
  const days = Math.max(0, Math.floor((now - at) / (24 * 60 * 60 * 1000)));
  if (days === 0) return "Today";
  if (days === 1) return "1 day ago";
  if (days <= 20) return `${days} days ago`;
  return days <= 56 ? `${Math.round(days / 7)} weeks ago` : "2+ months ago";
}

// A tab's count: 1,000 and up reads as "16.2k".
export function countText(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n);
}
