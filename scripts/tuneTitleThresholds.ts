import { supabase } from "../database/queries/client.js";
import { embedTitles } from "../server/src/embeddings/embeddings.js";
import { decideLink, loadNearest } from "../server/src/worker/titles/similarity.js";

// Compares similarity picks with Gemini's answers in title_synonyms, to choose SIMILARITY_THRESHOLDS. Needs every
// standard title embedded (npm run embed:backfill standard-titles); it embeds the sampled titles itself.
//   npm run titles:tune [gemini-answered sample, default 500] [no-match sample, default 150]
const POSITIVES = Number(process.argv[2] ?? 500);
const NEGATIVES = Number(process.argv[3] ?? 150);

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
  const gemini = await all<{ title: string; standard_title_id: string; rank: number }>((from) =>
    supabase.from("title_synonyms").select("title, standard_title_id, rank").is("source", null).order("title").range(from, from + 999),
  );
  const esco = new Set(
    (await all<{ title: string }>((from) => supabase.from("title_synonyms").select("title").eq("source", "esco").order("title").range(from, from + 999))).map((r) => r.title),
  );
  const answers = new Map<string, { rank1: string; all: Set<string> }>();
  for (const row of gemini.sort((a, b) => a.rank - b.rank)) {
    if (esco.has(row.title)) continue;
    const a = answers.get(row.title) ?? { rank1: row.standard_title_id, all: new Set<string>() };
    a.all.add(row.standard_title_id);
    answers.set(row.title, a);
  }
  const unmatched = (await all<{ title: string }>((from) => supabase.from("unmatched_titles").select("title").order("title").range(from, from + 999))).map((r) => r.title);

  const positives = sample([...answers.keys()], POSITIVES);
  const negatives = sample(unmatched, NEGATIVES);
  const embedded = await embedTitles([...positives, ...negatives]);
  if (embedded.errors.length) console.error(embedded.errors);
  const nearest = await loadNearest([...positives, ...negatives]);
  const pos = positives.filter((t) => nearest.has(t));
  const neg = negatives.filter((t) => nearest.has(t));
  console.log(`Gemini-answered titles: ${answers.size} (sampled ${pos.length}); Gemini no-match titles: ${unmatched.length} (sampled ${neg.length})`);

  // Top-1 agreement with no thresholds at all, for reference.
  const top1 = pos.filter((t) => answers.get(t)!.all.has(nearest.get(t)![0]!.standard_title_id)).length;
  console.log(`Unthresholded top-1 in Gemini's answer: ${((top1 / pos.length) * 100).toFixed(1)}%`);

  console.log("minSim margin | linked% agreeInSet% agreeRank1% | noMatchLinked% | toGemini%");
  for (const minSimilarity of [0.65, 0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82, 0.84, 0.86, 0.88, 0.9]) {
    for (const minMargin of [0, 0.01, 0.02, 0.03, 0.05]) {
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
      const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : "-").padStart(5);
      const toGemini = (pos.length - linked + neg.length - falseLinks) / (pos.length + neg.length);
      console.log(
        `${minSimilarity.toFixed(2)}  ${minMargin.toFixed(2)}  | ${pct(linked, pos.length)} ${pct(inSet, linked)} ${pct(rank1, linked)} | ${pct(falseLinks, neg.length)} | ${(toGemini * 100).toFixed(1)}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
