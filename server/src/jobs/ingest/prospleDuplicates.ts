import { deleteJobsById, loadBoardPostings, loadCompanyPostings, type Posting } from "../../../../database/queries/jobs.js";
import { loadCompanies } from "../../../../database/queries/companies.js";
import { errorMessage } from "../../shared/errors.js";
import { isEmployer, titleSimilarity, TITLE_MATCH } from "../web/fuzzy.js";

// A role Prosple lists that an employer's own board lists too is kept as Prosple's: the same ad (apply link), or the
// same employer with a similar title. The employer's copy is deleted when Prosple is read, and left out when the
// employer's board is read; each pair is logged.

export interface Role {
  company_name?: string | null;
  title: string;
  apply_url: string | null;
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

export function sameRole(prosple: Role, own: Role): boolean {
  const ad = adKey(prosple.apply_url);
  if (ad !== null && ad === adKey(own.apply_url)) return true;
  return (
    !!prosple.company_name &&
    !!own.company_name &&
    isEmployer(own.company_name, prosple.company_name) &&
    titleSimilarity(prosple.title, own.title) >= TITLE_MATCH
  );
}

const pairLine = (prosple: Role, own: Role, board: string) =>
  `prosple duplicate: kept "${prosple.title}" (${prosple.company_name ?? "no employer"}) over ${board}'s "${own.title}" (${own.company_name ?? "no employer"})`;

export interface Company {
  id: string;
  name: string;
  job_board: string;
}

export interface RemoveDeps {
  companies: () => Promise<Company[]>;
  postings: (companyIds: string[]) => Promise<Posting[]>;
  remove: (jobIds: string[]) => Promise<void>;
  log: (line: string) => void;
}

const removeDeps: RemoveDeps = {
  companies: () => loadCompanies<Company>(null),
  postings: loadCompanyPostings,
  remove: deleteJobsById,
  log: console.log,
};

// After Prosple's roles are saved: deletes every employer board's job that is one of them. The ids deleted.
export async function removeEmployerCopies(roles: Role[], deps: RemoveDeps = removeDeps): Promise<string[]> {
  forgetProspleRoles();
  const employers = [...new Set(roles.flatMap((role) => role.company_name ?? []))];
  if (employers.length === 0) return [];
  // Only the companies that are one of Prosple's employers, and each one's roles, are compared.
  const rolesOf = new Map<string, Role[]>();
  const boardOf = new Map<string, string>();
  for (const company of await deps.companies()) {
    if (company.job_board === "prosple") continue;
    const named = new Set(employers.filter((employer) => isEmployer(company.name, employer)));
    if (named.size === 0) continue;
    rolesOf.set(
      company.id,
      roles.filter((role) => !!role.company_name && named.has(role.company_name)),
    );
    boardOf.set(company.id, company.job_board);
  }
  if (rolesOf.size === 0) return [];
  const copies: string[] = [];
  for (const own of await deps.postings([...rolesOf.keys()])) {
    const prosple = rolesOf.get(own.company_id)?.find((role) => sameRole(role, own));
    if (!prosple) continue;
    deps.log(pairLine(prosple, own, boardOf.get(own.company_id)!));
    copies.push(own.id);
  }
  if (copies.length > 0) await deps.remove(copies);
  return copies;
}

// Prosple's saved roles, loaded once in a while for the employers' boards read meanwhile.
const ROLES_TTL_MS = 30 * 60 * 1000;
let prospleRoles: { at: number; roles: Promise<Role[]> } | null = null;

function forgetProspleRoles(): void {
  prospleRoles = null;
}

function savedProspleRoles(now = Date.now()): Promise<Role[]> {
  if (!prospleRoles || now - prospleRoles.at > ROLES_TTL_MS) {
    const roles = loadBoardPostings("prosple");
    prospleRoles = { at: now, roles };
    roles.catch(forgetProspleRoles);
  }
  return prospleRoles.roles;
}

// An employer board's jobs without the ones Prosple lists: those are Prosple's.
export function withoutProspleRoles<T extends Role>(
  rows: T[],
  companyName: string,
  board: string,
  prosple: Role[],
  log: (line: string) => void = console.log,
): T[] {
  const theirs = prosple.filter((role) => !!role.company_name && isEmployer(companyName, role.company_name));
  if (theirs.length === 0) return rows;
  return rows.filter((row) => {
    const role = theirs.find((r) => sameRole(r, row));
    if (role) log(pairLine(role, row, board));
    return !role;
  });
}

// withoutProspleRoles with Prosple's saved roles; the rows unchanged, with the error, when they can't be loaded.
export async function leaveToProsple<T extends Role>(
  rows: T[],
  companyName: string,
  board: string,
  load: () => Promise<Role[]> = savedProspleRoles,
): Promise<{ rows: T[]; error: string | null }> {
  try {
    return { rows: withoutProspleRoles(rows, companyName, board, await load()), error: null };
  } catch (err) {
    return { rows, error: `loading Prosple's roles failed: ${errorMessage(err)}` };
  }
}
