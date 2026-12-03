import "../../../database/env.js";
import { writeFile } from "node:fs/promises";
import { loadKnownCompanies } from "../../../database/queries/lists.js";
import { ingestCompany, type Company } from "../jobs/ingest/ingestJobs.js";
import { defaultDeps, fetchListJobs, summarise } from "../jobs/lists/listJobs.js";

// Matches a GitHub list's roles to employers' own ads now, without waiting for the nightly sync: employers' boards
// found on the way are added as companies and fetched (with their titles embedded as they're saved). When the list has
// a companies row of its own (job_board github_list), that row is ingested instead, so the ads found on employers'
// sites are saved as its jobs too. --out writes every role's outcome as JSON.
//   npm run lists:resolve -- workopia/Australia-Graduate-Jobs --out outcomes.json

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? args[outAt + 1] : undefined;
  const repo = args.find((arg, i) => !arg.startsWith("--") && i !== outAt + 1);
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("usage: npm run lists:resolve -- <owner/repo> [--out file.json]");

  const list = (await loadKnownCompanies()).find((c) => c.job_board === "github_list" && c.company_board_id === repo);
  if (list) {
    const errors = await ingestCompany(list as Company);
    for (const error of errors) console.warn(error);
    return;
  }

  const run = await fetchListJobs(
    repo,
    null,
    defaultDeps((company) => ingestCompany(company)),
  );
  if (!run.result.ok) throw new Error(`reading ${repo} failed: ${run.result.reason}`);
  for (const error of run.errors) console.warn(error);
  console.log(`${repo}: ${run.outcomes.length} roles: ${summarise(run.outcomes)}`);
  console.log(`added ${run.added.length} companies: ${run.added.map((c) => `${c.job_board}/${c.company_board_id}`).join(", ")}`);
  if (out) {
    const rows = run.outcomes.map(({ role, ad, ...outcome }) => ({ ...outcome, role, adTitle: ad?.title ?? null }));
    await writeFile(out, JSON.stringify({ repo, added: run.added, outcomes: rows }, null, 2));
  }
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
