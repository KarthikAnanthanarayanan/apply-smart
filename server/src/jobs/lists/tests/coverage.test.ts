import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCoverage, coverageSetting, recordCoverage, type CoverageDeps, type StoredCoverage } from "../coverage.js";
import type { RoleCover } from "../listJobs.js";
import type { ListRole } from "../../boards/githubList.js";

const REPO = "owner/list";
const LIST = { id: "list", name: "Graduate jobs list", job_board: "github_list" as const, company_board_id: REPO };

function role(key: string, ids: string[]): ListRole {
  return {
    key,
    ids,
    company: "Acme",
    title: key,
    location: null,
    city: null,
    state: null,
    placeKnown: true,
    link: null,
    skills: [],
    salary: null,
    postedAt: null,
  };
}

// The list names ids; jobs holds the saved jobs; the coverage setting is kept in memory.
function deps(ids: string[], jobs: Record<string, string>, saved: Set<string> = new Set(Object.values(jobs))) {
  const settings = new Map<string, StoredCoverage>();
  const d: CoverageDeps = {
    entries: async () => ({ ok: true, entries: ids.map((id) => ({ id, label: `Acme: role ${id}` })) }),
    listJobIds: async () => new Map(Object.entries(jobs)),
    existingJobIds: async (jobIds) => new Set(jobIds.filter((id) => saved.has(id))),
    load: async (key) => settings.get(key) ?? null,
    save: async (key, value) => void settings.set(key, value),
    now: () => Date.parse("2026-12-04T00:00:00Z"),
  };
  return { d, settings };
}

const covers: RoleCover[] = [
  { role: role("ad", ["1"]), type: "a", jobId: null, boardJobId: "ad" },
  { role: role("board", ["2"]), type: "b", jobId: "employer-job", boardJobId: null },
  { role: role("listed", ["3", "4"]), type: "c", jobId: null, boardJobId: "listed" },
];

describe("recordCoverage and checkCoverage", () => {
  it("passes when every id the list names has a saved job, and splits them by type", async () => {
    const { d, settings } = deps(
      ["1", "2", "3", "4"],
      { ad: "list-job-1", listed: "list-job-2" },
      new Set(["list-job-1", "list-job-2", "employer-job"]),
    );
    const result = await recordCoverage(LIST, covers, d);
    assert.equal(result.ok, true, result.summary);
    assert.deepEqual(result.covered, { a: 1, b: 1, c: 2 });
    assert.equal(result.total, 4);
    assert.match(result.summary, /^coverage 4\/4 \(100%\)/);
    assert.equal(settings.get(coverageSetting(REPO))!.roles["4"]!.job_id, "list-job-2");
  });

  it("fails, naming the role, when a role's job didn't save", async () => {
    const { d } = deps(["1", "2", "3", "4"], { ad: "list-job-1" }, new Set(["list-job-1", "employer-job"]));
    const result = await recordCoverage(LIST, covers, d);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ["3 Acme: role 3", "4 Acme: role 4"]);
    assert.match(result.summary, /coverage FAILED: 2\/4/);
  });

  it("fails when the list names a role the last run didn't cover", async () => {
    const { d } = deps(
      ["1", "2", "3", "4", "5"],
      { ad: "list-job-1", listed: "list-job-2" },
      new Set(["list-job-1", "list-job-2", "employer-job"]),
    );
    await recordCoverage(LIST, covers, d);
    const result = await checkCoverage(REPO, d);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ["5 Acme: role 5"]);
  });

  it("fails when a covering job has since been deleted (an employer's board closed it)", async () => {
    const saved = new Set(["list-job-1", "list-job-2", "employer-job"]);
    const { d } = deps(["1", "2", "3", "4"], { ad: "list-job-1", listed: "list-job-2" }, saved);
    await recordCoverage(LIST, covers, d);
    saved.delete("employer-job");
    const result = await checkCoverage(REPO, d);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ["2 Acme: role 2"]);
  });

  it("fails, without counting anything, when the list can't be read", async () => {
    const { d } = deps([], {});
    const result = await checkCoverage(REPO, { ...d, entries: async () => ({ ok: false, reason: "HTTP 500" }) });
    assert.equal(result.ok, false);
    assert.match(result.summary, /reading the list failed/);
  });
});
