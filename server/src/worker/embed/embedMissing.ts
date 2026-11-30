import {
  countUnembeddedStandardTitles,
  embedMissingJobs,
  embedStandardTitles,
} from "../../embeddings/embeddings.js";

// Embeds what has no embedding yet, standard titles first, until Gemini's daily embedding quota runs out, so a backfill
// finishes over as many nights as it needs. Embedding failures are warnings: what failed is tried again the next night.
export async function embedMissing(): Promise<void> {
  const unembeddedBefore = await countUnembeddedStandardTitles();
  const standardTitles = await embedStandardTitles();
  for (const warning of standardTitles.errors) console.warn(warning);
  const unembedded = await countUnembeddedStandardTitles();
  console.log(`Embedded ${standardTitles.embedded} standard titles, ${unembedded} left`);
  if (unembeddedBefore > 0 && unembedded === 0) {
    console.log(
      "Every standard title is now embedded: tagging links titles by similarity from the next nightly run. " +
        "Run npm run titles:tune before then to set its thresholds.",
    );
  }
  if (standardTitles.quotaReached) return;

  const jobs = await embedMissingJobs();
  for (const warning of jobs.errors) console.warn(warning);
  console.log(`Embedded ${jobs.embedded} jobs${jobs.quotaReached ? ", the rest wait for the quota to reset" : ""}`);
}
