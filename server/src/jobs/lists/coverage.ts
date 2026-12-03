import { getSetting, setSetting } from "../../../../database/queries/settings.js";
import { loadExistingJobIds, loadListJobIds } from "../../../../database/queries/lists.js";
import { listEntries } from "../boards/githubList.js";
import type { Company } from "../ingest/ingestJobs.js";
import type { CoverType, RoleCover } from "./listJobs.js";
import { errorMessage } from "../../shared/errors.js";

// Every role a GitHub list names must be covered by exactly one job (listJobs.ts: a, b or c). After each run of the
// list the job covering each of its ids is saved in settings; the check reads the list again and counts the ids whose
// job is still saved.

export const coverageSetting = (repo: string) => `list_coverage:${repo}`;

export interface StoredCoverage {
  checked_at: string;
  roles: Record<string, { type: CoverType; job_id: string }>; // by the list's id for the role
}

export interface CoverageResult {
  ok: boolean;
  total: number;
  covered: Record<CoverType, number>;
  missing: string[]; // "<id> <employer>: <title>" of each role not covered
  summary: string;
}

export interface CoverageDeps {
  entries: typeof listEntries;
  listJobIds: (listId: string) => Promise<Map<string, string>>;
  existingJobIds: (jobIds: string[]) => Promise<Set<string>>;
  load: (key: string) => Promise<StoredCoverage | null>;
  save: (key: string, value: StoredCoverage) => Promise<void>;
  now: () => number;
}

const defaultDeps: CoverageDeps = {
  entries: listEntries,
  listJobIds: loadListJobIds,
  existingJobIds: loadExistingJobIds,
  load: (key) => getSetting<StoredCoverage>(key),
  save: setSetting,
  now: Date.now,
};

// Saves the job covering each role after a run (once the list's own jobs are saved), then checks the list against it.
export async function recordCoverage(list: Company, covers: RoleCover[], deps: CoverageDeps = defaultDeps): Promise<CoverageResult> {
  try {
    const listJobs = await deps.listJobIds(list.id);
    const roles: StoredCoverage["roles"] = {};
    for (const cover of covers) {
      const jobId = cover.jobId ?? (cover.boardJobId ? listJobs.get(cover.boardJobId) : undefined);
      if (!jobId) continue; // its job didn't save: the check names it
      for (const id of cover.role.ids.length > 0 ? cover.role.ids : [cover.role.key]) roles[id] = { type: cover.type, job_id: jobId };
    }
    await deps.save(coverageSetting(list.company_board_id), { checked_at: new Date(deps.now()).toISOString(), roles });
  } catch (err) {
    return failed(`coverage not recorded: ${errorMessage(err)}`);
  }
  return checkCoverage(list.company_board_id, deps);
}

// The list's roles now, each looked up in the last run's coverage: ok only when every one has a job that's still saved.
export async function checkCoverage(repo: string, deps: CoverageDeps = defaultDeps): Promise<CoverageResult> {
  try {
    const listed = await deps.entries(repo);
    if (!listed.ok) return failed(`coverage not checked: reading the list failed: ${listed.reason}`);
    const stored = await deps.load(coverageSetting(repo));
    const roles = stored?.roles ?? {};
    const existing = await deps.existingJobIds([...new Set(Object.values(roles).map((r) => r.job_id))]);
    const covered: Record<CoverType, number> = { a: 0, b: 0, c: 0 };
    const missing: string[] = [];
    for (const { id, label } of listed.entries) {
      const cover = roles[id];
      if (cover && existing.has(cover.job_id)) covered[cover.type]++;
      else missing.push(`${id} ${label}`);
    }
    const total = listed.entries.length;
    const count = total - missing.length;
    const split = `a (employer's ad) ${covered.a}, b (employer's board) ${covered.b}, c (as listed) ${covered.c}`;
    const summary =
      missing.length === 0
        ? `coverage ${count}/${total} (100%): ${split}`
        : `coverage FAILED: ${count}/${total}: ${split}; not covered: ${missing.slice(0, 20).join("; ")}${missing.length > 20 ? ` and ${missing.length - 20} more` : ""}`;
    return { ok: missing.length === 0, total, covered, missing, summary };
  } catch (err) {
    return failed(`coverage not checked: ${errorMessage(err)}`);
  }
}

function failed(reason: string): CoverageResult {
  return { ok: false, total: 0, covered: { a: 0, b: 0, c: 0 }, missing: [], summary: `coverage FAILED: ${reason}` };
}
