import { supabase } from "../database/client.js";
import { allPages } from "../database/queries/pages.js";
import { normaliseTitle } from "../database/queries/titleSynonyms.js";
import { embedTitles } from "../server/src/ai/embeddings/embeddings.js";
import { queryText } from "../server/src/ai/embeddings/texts.js";

// One-off backfill: embeds every distinct custom title not embedded yet, at the background pacing, until the day's
// embedding budget runs out. Run once a day until it prints "remaining 0".
//   npm run titles:embed-all
const CHUNK = 500; // titles handed to embedTitles at a time

// Every title in title_synonyms and titles, every job's normalised title and every user's wanted role.
async function unembeddedCustomTitles(): Promise<{ total: number; missing: string[] }> {
  const column = <T>(what: string, table: string, columns: string) =>
    allPages<T>(what, (from, to) => supabase.from(table).select(columns).order(columns.split(",")[0]!).range(from, to) as never);
  const synonyms = await column<{ title: string }>("title synonyms", "title_synonyms", "title,standard_title_id");
  const titles = await column<{ title: string }>("titles", "titles", "title");
  const embeddedTitles = await allPages<{ title: string }>("embedded titles", (from, to) =>
    supabase.from("titles").select("title").not("embedding", "is", null).order("title").range(from, to),
  );
  const jobs = await column<{ id: string; normalised_title: string | null }>("jobs", "jobs", "id,normalised_title");
  const profiles = await column<{ id: string; wanted_roles: string[] | null }>("profiles", "profiles", "id,wanted_roles");
  const all = new Set(
    [
      ...synonyms.map((r) => r.title),
      ...titles.map((r) => r.title),
      ...jobs.map((r) => r.normalised_title ?? ""),
      ...profiles.flatMap((r) => r.wanted_roles ?? []),
    ].map(normaliseTitle).filter(Boolean),
  );
  const embedded = new Set(embeddedTitles.map((r) => r.title));
  return { total: all.size, missing: [...all].filter((t) => !embedded.has(t)).sort() };
}

async function main() {
  const before = await unembeddedCustomTitles();
  console.log(`${new Date().toISOString()} custom titles ${before.total}, unembedded ${before.missing.length}`);
  let embedded = 0;
  for (let start = 0; start < before.missing.length; start += CHUNK) {
    const result = await embedTitles(before.missing.slice(start, start + CHUNK));
    embedded += result.embedded;
    for (const error of result.errors) console.error(error);
    console.log(`${new Date().toISOString()} ${embedded}/${before.missing.length}`);
    if (result.quotaReached) break;
  }
  const after = await unembeddedCustomTitles();
  const stillMissing = new Set(after.missing);
  // Roughly four characters a token.
  const tokens = before.missing.filter((t) => !stillMissing.has(t)).reduce((sum, t) => sum + queryText(t).length / 4, 0);
  console.log(
    `${new Date().toISOString()} embedded ${embedded} today (~${Math.round(tokens)} tokens), remaining ${after.missing.length} of ${after.total}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
