import "../../../database/env.js";
import { writeFile } from "node:fs/promises";
import { addCompany, loadListCompany } from "../../../database/queries/lists.js";
import { ingestCompany, takeListRun, type Company } from "../jobs/ingest/ingestJobs.js";
import { checkCoverage } from "../jobs/lists/coverage.js";

// Runs a GitHub list now, without waiting for the nightly sync: adds the list's companies row if it has none, then
// ingests it like any board (every role covered by the employer's ad, the employer's board, or the role as listed;
// employers' boards found on the way are added as companies), then checks that every role the list names is covered.
// Exits 1 when coverage is below 100%. --out writes every role's outcome as JSON.
//   npm run lists:resolve -- workopia/Australia-Graduate-Jobs --out outcomes.json
// --check-only just checks coverage against the last run. --checkpoint file.jsonl records each employer as it's
// resolved, and a run given the same file resumes from the employers it already finished.

// The list row's own name: never shown, since its jobs carry each role's employer.
const LIST_COMPANY_NAME = "Graduate jobs list";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? args[outAt + 1] : undefined;
  const checkpointAt = args.indexOf("--checkpoint");
  if (checkpointAt >= 0) process.env.LIST_CHECKPOINT = args[checkpointAt + 1];
  const repo = args.find((arg, i) => !arg.startsWith("--") && i !== outAt + 1 && i !== checkpointAt + 1);
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error("usage: npm run lists:resolve -- <owner/repo> [--out file.json] [--check-only]");

  if (!args.includes("--check-only")) {
    const list =
      (await loadListCompany(repo)) ?? (await addCompany({ name: LIST_COMPANY_NAME, job_board: "github_list", company_board_id: repo }));
    const errors = await ingestCompany(list as Company);
    for (const error of errors) console.warn(error);
    const run = takeListRun(list.id);
    if (out && run) {
      const rows = run.outcomes.map(({ role, ad, ...outcome }) => ({ ...outcome, role, adTitle: ad?.title ?? null }));
      const covers = run.covers.map((c) => ({ key: c.role.key, ids: c.role.ids, type: c.type, jobId: c.jobId, boardJobId: c.boardJobId }));
      await writeFile(out, JSON.stringify({ repo, added: run.added, outcomes: rows, covers }, null, 2));
    }
  }

  const coverage = await checkCoverage(repo);
  console.log(coverage.summary);
  for (const role of coverage.missing) console.log(`  not covered: ${role}`);
  if (!coverage.ok) process.exitCode = 1;
}

// Node exits, with status 0, when nothing is left to wait on: a promise that never settles would end the run silently.
let finished = false;
process.on("beforeExit", () => {
  if (!finished) {
    console.error("lists:resolve stopped before finishing: something waited on a promise that never settled");
    process.exitCode = 1;
  }
});

main()
  .then(() => {
    finished = true;
  })
  .catch((err) => {
    finished = true;
    console.error(err);
    process.exitCode = 1;
  });
