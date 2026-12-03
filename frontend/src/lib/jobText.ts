const DAY_MS = 24 * 60 * 60 * 1000;

const EMPLOYMENT: Record<string, string> = {
  internship: "Internship",
  graduate: "Graduate program",
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  casual: "Casual",
};

const WORK_MODE: Record<string, string> = { on_site: "On-site", hybrid: "Hybrid", remote: "Remote" };

export function employmentLabel(value: string | null): string | null {
  return value ? (EMPLOYMENT[value] ?? null) : null;
}

export function workModeLabel(value: string | null): string | null {
  return value ? (WORK_MODE[value] ?? null) : null;
}

// What the toast says once Apply opens the job: the employer's careers page, or a job site's listing of the role.
export function appliedMessage(job: { company: string | null; listing: boolean }): string {
  if (job.listing) return "Opened the job listing. Saved to Clicked.";
  const company = job.company ? `${job.company}’s` : "the employer’s";
  return `Opened ${company} careers page. Saved to Clicked.`;
}

// Whole days since the job was posted, never weeks: "Posted today", "Posted 1 day ago", "Posted 12 days ago".
export function postedText(postedAt: string | null, now: number = Date.now()): string | null {
  if (!postedAt) return null;
  const at = Date.parse(postedAt);
  if (Number.isNaN(at)) return null;
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  if (days === 0) return "Posted today";
  return days === 1 ? "Posted 1 day ago" : `Posted ${days} days ago`;
}

// The score ring: brand from 75, slate below, and faded under 50.
export function ringStyle(score: number): { colour: string; opacity: number; tile: string } {
  return {
    colour: score >= 75 ? "var(--brand)" : "var(--slate)",
    opacity: score < 50 ? 0.4 : 1,
    tile: score >= 75 ? "var(--tint)" : "var(--wash)",
  };
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}
