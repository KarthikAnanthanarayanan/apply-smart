import { supabase } from "../database/queries/client.js";
import { getSetting, SIMILARITY_LINKED_AT } from "../database/queries/settings.js";
import { embedTitles } from "../server/src/embeddings/embeddings.js";
import { decideLink, loadNearest } from "../server/src/worker/titles/similarity.js";

// Compares similarity picks with Gemini's answers in title_synonyms, to choose SIMILARITY_THRESHOLDS. It embeds the
// sampled titles itself. Run it once every standard title is embedded, before the nightly tagging links any title by
// similarity: after that title_synonyms holds similarity's own answers too, and the script refuses to run.
//   npm run titles:tune [gemini-answered sample, default 500]
// No-match titles are sampled in proportion, as often as Gemini finds no match for a new title.
const POSITIVES = Number(process.argv[2] ?? 500);
const MIN_AGREEMENT = 0.97; // the recommended thresholds link the most titles while agreeing with Gemini this often

async function all<T>(build: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from);
    if (error) throw new Error(error.message);
    rows.push(...data!);
    if (data!.length < 1000) break;
  }
  return rows;
}

function sample<T>(items: T[], n: number): T[] {
  // Deterministic shuffle so reruns reuse the same cached embeddings.
  const scored = items.map((item, i) => ({ item, key: (i * 2654435761) % 4294967296 }));
  return scored.sort((a, b) => a.key - b.key).slice(0, n).map((s) => s.item);
}

async function main() {
  const linkedAt = await getSetting<string>(SIMILARITY_LINKED_AT);
  if (linkedAt) {
    throw new Error(
      `Similarity has linked titles since ${linkedAt}, so title_synonyms no longer holds only Gemini's answers to compare with`,
    );
  }

  const standardTitles = await all<{ id: string; name: string; esco_synonyms: string[]; embedded: boolean }>((from) =>
    supabase.from("standard_titles").select("id, name, esco_synonyms, embedded:embedding").order("id").range(from, from + 999),
  );
  const embedded = new Set(standardTitles.filter((s) => s.embedded !== null).map((s) => s.id));
  // ESCO's own labels are linked from title_synonyms for free, so similarity never sees them. They're left out.
  const escoLabels = new Set(standardTitles.flatMap((s) => [s.name.trim().toLowerCase(), ...s.esco_synonyms]));

  const synonyms = await all<{ title: string; standard_title_id: string; rank: number }>((from) =>
    supabase.from("title_synonyms").select("title, standard_title_id, rank").order("title").order("standard_title_id").range(from, from + 999),
  );
  const answers = new Map<string, { rank1: string; all: Set<string> }>();
  for (const row of synonyms.sort((a, b) => a.rank - b.rank)) {
    if (escoLabels.has(row.title)) continue;
    const a = answers.get(row.title) ?? { rank1: row.standard_title_id, all: new Set<string>() };
    a.all.add(row.standard_title_id);
    answers.set(row.title, a);
  }
  const unmatched = (await all<{ title: string }>((from) => supabase.from("unmatched_titles").select("title").order("title").range(from, from + 999))).map((r) => r.title);

  // Only titles whose answer similarity could find: with part of the standard titles embedded, the rest can't be found.
  const testable = [...answers].filter(([, a]) => embedded.has(a.rank1)).map(([title]) => title);
  const positives = sample(testable, POSITIVES);
  const negatives = sample(unmatched, Math.round((positives.length * unmatched.length) / answers.size));
  const embeddedTitles = await embedTitles([...positives, ...negatives]);
  if (embeddedTitles.errors.length) console.error(embeddedTitles.errors);
  const nearest = await loadNearest([...positives, ...negatives]);
  const pos = positives.filter((t) => nearest.has(t));
  const neg = negatives.filter((t) => nearest.has(t));
  console.log(
    `Standard titles embedded: ${embedded.size}/${standardTitles.length}. Gemini-answered titles: ${answers.size}, ` +
      `${testable.length} with their rank-1 answer embedded (sampled ${pos.length}); Gemini no-match titles: ${unmatched.length} (sampled ${neg.length})`,
  );

  // Top-1 agreement with no thresholds at all, for reference.
  const top1 = pos.filter((t) => answers.get(t)!.rank1 === nearest.get(t)![0]?.standard_title_id).length;
  console.log(`Unthresholded top-1 equal to Gemini's rank 1: ${((top1 / pos.length) * 100).toFixed(1)}%`);

  // linked: titles similarity links, of all tested. agree: its first pick is Gemini's rank 1, of every title it links,
  // a linked no-match title counting as a disagreement. inSet: its first pick is any of Gemini's answers.
  const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : "-").padStart(5);
  console.log("minSim margin | linked% agree% inSet% | noMatchLinked%");
  let best: { minSimilarity: number; minMargin: number; linked: number; agree: number } | null = null;
  for (let minSimilarity = 0.7; minSimilarity <= 0.951; minSimilarity += 0.01) {
    for (const minMargin of [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.07, 0.1]) {
      const t = { minSimilarity, minMargin };
      let linked = 0, inSet = 0, rank1 = 0;
      for (const title of pos) {
        const ids = decideLink(nearest.get(title)!, t);
        if (!ids) continue;
        linked++;
        if (answers.get(title)!.all.has(ids[0]!)) inSet++;
        if (answers.get(title)!.rank1 === ids[0]) rank1++;
      }
      const falseLinks = neg.filter((title) => decideLink(nearest.get(title)!, t)).length;
      const decided = linked + falseLinks;
      console.log(
        `${minSimilarity.toFixed(2)}  ${minMargin.toFixed(2)}  | ${pct(decided, pos.length + neg.length)} ${pct(rank1, decided)} ${pct(inSet, decided)} | ${pct(falseLinks, neg.length)}`,
      );
      const agree = decided ? rank1 / decided : 0;
      if (agree >= MIN_AGREEMENT && (!best || decided > best.linked)) best = { minSimilarity, minMargin, linked: decided, agree };
    }
  }
  console.log(
    best
      ? `Links the most titles at ${pct(MIN_AGREEMENT, 1).trim()}%+ agreement: minSimilarity ${best.minSimilarity.toFixed(2)}, minMargin ${best.minMargin.toFixed(2)} (${pct(best.linked, pos.length + neg.length).trim()}% linked, ${pct(best.agree, 1).trim()}% agree)`
      : `No thresholds agree with Gemini ${pct(MIN_AGREEMENT, 1).trim()}% of the time`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
