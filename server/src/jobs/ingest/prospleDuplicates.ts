import { loadEmployerPostings, postingKey, type EmployerPostings } from "../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";

// A GitHub list's role that one of our boards already lists, straight from the employer, is that board's job: the list
// holds no copy of it. A role is the same when its apply link is the same ad, or when the same employer has the same
// title in the same place (the parts of the employer's duplicate_key that a list's role has too).

interface ListRow {
  title: string;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  company_name?: string | null;
}

// Query parameters that name the ad itself, so a link that differs only in them is a different ad.
const ID_PARAMS = new Set(["gh_jid", "jid", "jobid", "job_id", "id"]);

// The ad a link is for, ignoring what doesn't change it: scheme, www, tracking parameters, a trailing slash, a locale
// segment ("/en-US/"), case, and which of Greenhouse's hosts serves it.
export function adKey(url: string | null): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  let host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (/(^|\.)greenhouse\.io$/.test(host)) host = "greenhouse.io";
  const path = parsed.pathname
    .toLowerCase()
    .replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/)/, "")
    .replace(/\/+$/, "");
  const ids = [...parsed.searchParams]
    .filter(([name]) => ID_PARAMS.has(name.toLowerCase()))
    .map(([name, value]) => `${name.toLowerCase()}=${value}`)
    .sort();
  return `${host}${path}${ids.length > 0 ? `?${ids.join("&")}` : ""}`;
}

// The link's last path segment (or its id parameter), which both copies of an ad end with: what the database is
// searched by before the full comparison.
export function adTail(url: string | null): string | null {
  const key = adKey(url);
  if (!key) return null;
  const id = key.match(/[?&][^=]+=([^&]+)$/)?.[1];
  return id ?? key.split("?")[0]!.split("/").filter(Boolean).at(-1) ?? null;
}

const employerKey = (company: string, title: string, city: string | null, state: string | null) =>
  `${company.trim().toLowerCase()}|${postingKey(normaliseTitle(title), city, state)}`;

// For each row, the id of an employer board's job that is the same posting, or null: the same ad (apply link), or the
// same employer with the same title in the same place.
export function employerJobsFor<T extends ListRow>(rows: T[], own: EmployerPostings): (string | null)[] {
  const ownAds = new Map<string, string>();
  for (const { id, apply_url } of own.applyUrls) {
    const key = adKey(apply_url);
    if (key && !ownAds.has(key)) ownAds.set(key, id);
  }
  const ownPostings = new Map<string, string>();
  for (const p of own.postings) {
    const key = employerKey(p.company_name, p.title, p.city, p.state);
    if (!ownPostings.has(key)) ownPostings.set(key, p.id);
  }
  return rows.map((row) => {
    const ad = adKey(row.apply_url);
    const sameAd = ad !== null ? ownAds.get(ad) : undefined;
    const samePosting = row.company_name ? ownPostings.get(employerKey(row.company_name, row.title, row.city, row.state)) : undefined;
    return sameAd ?? samePosting ?? null;
  });
}

// employerJobsFor, loading only the postings that could match the rows.
export async function findEmployerJobs<T extends ListRow>(
  rows: T[],
  load: typeof loadEmployerPostings = loadEmployerPostings,
): Promise<(string | null)[]> {
  if (rows.length === 0) return [];
  const tails = [...new Set(rows.map((row) => adTail(row.apply_url)).filter((tail): tail is string => !!tail))];
  const names = [...new Set(rows.map((row) => row.company_name?.trim()).filter((name): name is string => !!name))];
  return employerJobsFor(rows, await load(tails, names, "github_list"));
}
