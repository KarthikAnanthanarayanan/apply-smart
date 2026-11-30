import { countUnembeddedStandardTitles } from "../../../../database/queries/standardTitles.js";
import { embedStandardTitles } from "./embeddings.js";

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
}
