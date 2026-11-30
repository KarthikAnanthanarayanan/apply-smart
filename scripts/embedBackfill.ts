import { supabase } from "../database/queries/client.js";
import {
  embedNewJobs,
  embedStandardTitles,
  ensureResumeEmbedding,
  type EmbedResult,
} from "../server/src/embeddings/embeddings.js";

// Embeds what's missing an embedding. Safe to run again: anything already embedded is skipped, and a run stopped by
// Gemini's daily quota carries on from where it got to.
//   npm run embed:backfill                  standard titles, jobs and resumes
//   npm run embed:backfill standard-titles  just one of them (or jobs, resumes)
const STEPS: Record<string, () => Promise<EmbedResult>> = {
  "standard-titles": embedStandardTitles,
  jobs: () => embedNewJobs(),
  resumes: embedResumes,
};

async function embedResumes(): Promise<EmbedResult> {
  const { data, error } = await supabase.from("resumes").select("user_id").eq("parse_status", "ready").is("embedding", null);
  if (error) throw new Error(`Could not load resumes: ${error.message}`);
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  for (const userId of new Set(data.map((row) => row.user_id as string))) {
    try {
      await ensureResumeEmbedding(userId);
      result.embedded++;
    } catch (err) {
      result.errors.push(`user ${userId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

async function main(): Promise<void> {
  const only = process.argv[2];
  if (only && !STEPS[only]) throw new Error(`Usage: npm run embed:backfill [${Object.keys(STEPS).join("|")}], got "${only}"`);
  for (const [name, step] of Object.entries(STEPS)) {
    if (only && name !== only) continue;
    const started = Date.now();
    const result = await step();
    console.log(`${name}: embedded ${result.embedded} in ${Math.round((Date.now() - started) / 1000)}s`);
    for (const error of result.errors) console.error(`${name}: ${error}`);
    if (result.errors.length > 0) process.exitCode = 1;
    if (result.quotaReached) break;
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
