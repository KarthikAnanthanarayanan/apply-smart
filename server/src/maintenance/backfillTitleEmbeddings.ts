import path from "node:path";
import dotenv from "dotenv";
import { fillMatchedTitles, loadJobTitles } from "../../../database/queries/titles.js";
import { embedJobTitles, titlesToEmbed } from "../ai/embeddings/embeddings.js";
import { embedBatchSize } from "../ai/llm/client/embed.js";
import { numberSettings } from "../shared/env.js";

// Embeds every distinct job title the titles cache doesn't have yet, in batched requests within background
// embedding's daily budget, then gives each job without a title embedding its title's, and each match scored before
// matched_title existed its user's nearest title. Safe to run again: what's done is skipped, and a run the budget stops
// carries on from there the next day. With --dry-run nothing is embedded or written.
//   npm run backfill:title-embeddings -- --dry-run
//   npm run backfill:title-embeddings

dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env"), quiet: true });

const SAMPLE = 15; // titles to embed printed by a dry run

// What a run would embed, and how long background embedding's daily budget takes to get through it.
export function backfillPlan(distinct: number, missing: number, perDay: number, perRequest: number) {
  return {
    distinct,
    cached: distinct - missing,
    toEmbed: missing,
    requests: Math.ceil(missing / perRequest),
    days: Math.ceil(missing / perDay),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}. Use --dry-run.`);
  const perDay = numberSettings.geminiEmbedBackgroundTextsPerDay();

  if (args.includes("--dry-run")) {
    const titles = await loadJobTitles();
    const { distinct, missing } = await titlesToEmbed(titles);
    const plan = backfillPlan(distinct.length, missing.length, perDay, embedBatchSize());
    console.log(`Dry run: nothing embedded or written. ${titles.length} jobs.`);
    console.log(`Distinct normalised job titles: ${plan.distinct}`);
    console.log(`Already cached in titles:       ${plan.cached}`);
    console.log(`To embed:                       ${plan.toEmbed} (${plan.requests} request(s) of up to ${embedBatchSize()} titles)`);
    console.log(`Days at ${perDay} titles a day:     ${plan.days}`);
    if (missing.length > 0) console.log(`First ${Math.min(SAMPLE, missing.length)}: ${missing.slice(0, SAMPLE).join(" | ")}`);
    return;
  }

  const result = await embedJobTitles();
  console.log(
    `Embedded ${result.embedded}/${result.missing} of ${result.distinct} distinct job titles; gave ${result.filled} jobs their title's embedding`,
  );
  if (result.quotaReached) console.log("The day's embedding budget ran out: run this again tomorrow for the rest.");
  for (const error of result.errors) console.error(error);
  console.log(`Gave ${await fillMatchedTitles()} matches the title that would have found them`);
  if (result.errors.length > 0) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
