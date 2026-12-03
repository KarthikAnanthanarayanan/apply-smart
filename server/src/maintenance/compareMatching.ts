import { readFileSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import pg from "pg";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { groupByScoringKey, type Candidate } from "../matching/scoreMatches.js";
import { MATCH_CUTOFF, MIN_CANDIDATES, selectCandidates } from "../matching/selectCandidates.js";
import { requireEnv } from "../shared/env.js";

// Comparison only, deleted with the standard-title system: runs both candidate selections for every confirmed user and
// the test personas, without scoring or saving anything, on a database whose job titles are all embedded (a local copy
// after npm run backfill:title-embeddings). Users' titles come from custom_titles, the personas' from the titles cache. Read in a read-only transaction; no Gemini calls. Existing matches are
// ignored in both modes, so each shows everything it would offer.
//   DATABASE_URL=<local> npx tsx src/maintenance/compareMatching.ts > report.md

dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env"), quiet: true });

const OLD_CANDIDATE_LIMIT = 250; // scoring keys the old method took a run
const OLD_MIN_SCORED_JOBS = 100; // and topped up to (0061)
const NOBODY = "00000000-0000-0000-0000-000000000000";

interface Job {
  id: string;
  title: string;
  company_name: string;
  key: string; // normalised title
}

function parseVector(text: string): Float32Array {
  return Float32Array.from(text.slice(1, -1).split(",").map(Number));
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
}

const bucketOf = (similarity: number) => (Math.floor(similarity * 20) / 20).toFixed(2);
const histogramLine = (counts: Map<string, number>) =>
  [...counts]
    .sort()
    .reverse()
    .map(([bucket, n]) => `${bucket}+: ${n}`)
    .join(", ");

async function main(): Promise<void> {
  const [databaseUrl] = requireEnv("DATABASE_URL");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  await client.query("begin transaction read only");
  try {
    const profiles = (
      await client.query<{ id: string; wanted_roles: string[] }>(
        "select id, wanted_roles from profiles where level is not null and cardinality(wanted_roles) > 0 order by id",
      )
    ).rows;
    const personas = (
      JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../test-resumes/personas/personas.json"), "utf8")) as {
        label: string;
        roles: string[];
      }[]
    ).filter((p) => !profiles.some((profile) => profile.wanted_roles.join() === p.roles.join()));
    const users = [
      ...profiles.map((p, i) => ({ label: `User ${i + 1} (${p.id.slice(0, 8)})`, roles: p.wanted_roles })),
      ...personas.map((p) => ({ label: `Persona: ${p.label}`, roles: p.roles })),
    ];

    const jobs: Job[] = (
      await client.query<{ id: string; title: string; company_name: string }>(
        "select j.id, j.title, c.name as company_name from jobs j join companies c on c.id = j.company_id",
      )
    ).rows.map((row) => ({ ...row, key: normaliseTitle(row.title) }));
    const titles = [...new Set([...jobs.map((job) => job.key), ...users.flatMap((u) => u.roles.map(normaliseTitle))])];
    const embeddings = new Map<string, Float32Array>();
    const { rows } = await client.query<{ title: string; e: string }>(
      `select distinct on (title) title, e from (
         select normalise_title(title) as title, title_embedding::text as e, 1 as rank from jobs where title_embedding is not null
         union all select title, embedding::text, 2 from custom_titles
         union all select title, embedding::text, 3 from titles where embedding is not null
       ) t where title = any($1) order by title, rank`,
      [titles],
    );
    for (const row of rows) embeddings.set(row.title, parseVector(row.e));
    const missing = titles.filter((title) => !embeddings.has(title));
    if (missing.length > 0) throw new Error(`${missing.length} titles have no embedding: run npm run backfill:title-embeddings first`);
    const jobById = new Map(jobs.map((job) => [job.id, job]));

    const results = [];
    for (const user of users) {
      const roleKeys = [...new Set(user.roles.map(normaliseTitle).filter(Boolean))];
      const similarity = (role: string, job: Job) => cosine(embeddings.get(role)!, embeddings.get(job.key)!);
      const best = (job: Job) => Math.max(...roleKeys.map((role) => similarity(role, job)));

      // Embedding mode, as title_candidates and selectCandidates do it: every job, nearest first.
      const byTitle = new Map<string, (Job & { similarity: number })[]>();
      for (const role of roleKeys) {
        byTitle.set(
          role,
          jobs
            .map((job) => ({ ...job, similarity: similarity(role, job) }))
            .sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : 1)),
        );
      }
      const selection = selectCandidates(byTitle);

      // Standard mode, as the old scoreMatches took them: match_candidates, topped up to 100 by related_candidates.
      const own = (await client.query("select * from match_candidates($1, $2, 1000)", [NOBODY, roleKeys])).rows as Candidate[];
      const short = OLD_MIN_SCORED_JOBS - own.length;
      const related =
        short > 0
          ? ((await client.query("select * from related_candidates($1, $2, $3)", [NOBODY, roleKeys, short])).rows as Candidate[])
          : [];
      const ownIds = new Set(own.map((job) => job.id));
      const standard = [
        ...groupByScoringKey([...own, ...related.filter((job) => !ownIds.has(job.id))], OLD_CANDIDATE_LIMIT).values(),
      ].flat();

      const embeddingIds = new Set(selection.jobs.map((job) => job.id));
      const standardIds = new Set(standard.map((job) => job.id));
      const both = [...embeddingIds].filter((id) => standardIds.has(id)).length;
      const union = embeddingIds.size + standardIds.size - both;
      results.push({
        user,
        selection,
        standard,
        embeddingIds,
        standardIds,
        both,
        difference: union === 0 ? 0 : 1 - both / union,
        onlyStandard: standard
          .filter((job) => !embeddingIds.has(job.id))
          .map((job) => ({ job: jobById.get(job.id)!, similarity: best(jobById.get(job.id)!) }))
          .sort((a, b) => b.similarity - a.similarity),
        bands: [
          [0.75, 0.8],
          [0.7, 0.75],
          [0.65, 0.7],
          [0.6, 0.65],
        ].map(([low, high]) => {
          const counts = new Map<string, number>();
          for (const job of jobs) {
            const s = best(job);
            if (s >= low! && s < high!) counts.set(job.key, (counts.get(job.key) ?? 0) + 1);
          }
          return {
            low: low!,
            high: high!,
            total: [...counts.values()].reduce((sum, n) => sum + n, 0),
            sample: [...counts]
              .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
              .slice(0, 8)
              .map(([title]) => title),
          };
        }),
      });
    }

    const out: string[] = [];
    const say = (line = "") => out.push(line);
    say(
      `${jobs.length} jobs, ${titles.length} distinct titles, all embedded locally. Settings: MATCH_CUTOFF ${MATCH_CUTOFF}, no floor, each title at least its share of ${MIN_CANDIDATES}, no maximum. Existing matches ignored in both modes. ${profiles.length} confirmed users and ${personas.length} personas.`,
    );
    say();
    say("#### 1. Per user");
    say();
    say("| User | Title | Jobs (picked / share) | Final cut-off | Embedding total | Reached 100 | Old method total | Both |");
    say("|:--|:--|--:|--:|--:|:--|--:|--:|");
    for (const r of results) {
      r.selection.titles.forEach((pick, i) => {
        const first = i === 0;
        say(
          `| ${first ? r.user.label : ""} | ${pick.title} | ${pick.picked} / ${pick.share} | ${pick.cutoff.toFixed(2)} | ${first ? r.embeddingIds.size : ""} | ${first ? (r.embeddingIds.size >= OLD_MIN_SCORED_JOBS ? "yes" : "no") : ""} | ${first ? r.standardIds.size : ""} | ${first ? r.both : ""} |`,
        );
      });
    }

    say();
    say("#### 2. The 3 users where the methods differ most");
    for (const r of [...results].sort((a, b) => b.difference - a.difference).slice(0, 3)) {
      say();
      say(`##### ${r.user.label}: ${r.user.roles.join(", ")}`);
      say();
      say(
        `Overlap: ${r.both} in both; ${r.embeddingIds.size - r.both} only embedding (of ${r.embeddingIds.size}); ${r.standardIds.size - r.both} only the old method (of ${r.standardIds.size}). Lowest similarity used ${r.selection.jobs.at(-1)?.similarity.toFixed(3) ?? "none"}.`,
      );
      say();
      say("Top 20 only embedding finds:");
      say();
      say("| Title | Company | Similarity | Matched title |");
      say("|:--|:--|--:|:--|");
      for (const job of r.selection.jobs.filter((job) => !r.standardIds.has(job.id)).slice(0, 20))
        say(`| ${job.title} | ${job.company_name} | ${job.similarity.toFixed(3)} | ${job.matched_title} |`);
      say();
      const shown = r.onlyStandard.length > 30 ? [...r.onlyStandard.slice(0, 15), ...r.onlyStandard.slice(-15)] : r.onlyStandard;
      say(
        `Only the old method finds: ${r.onlyStandard.length}${shown.length < r.onlyStandard.length ? " (the 15 most and 15 least similar shown)" : ""}`,
      );
      if (shown.length > 0) {
        const counts = new Map<string, number>();
        for (const { similarity } of r.onlyStandard) {
          const bucket = similarity < 0.6 ? "<0.60" : bucketOf(similarity);
          counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
        }
        say();
        say(`By similarity: ${histogramLine(counts)}`);
        say();
        say("| Title | Company | Embedding similarity |");
        say("|:--|:--|--:|");
        for (const { job, similarity } of shown) say(`| ${job.title} | ${job.company_name} | ${similarity.toFixed(3)} |`);
      }
    }

    say();
    say("#### 3. Similarity histogram, every embedding-mode candidate");
    say();
    const all = new Map<string, number>();
    for (const r of results)
      for (const job of r.selection.jobs) all.set(bucketOf(job.similarity), (all.get(bucketOf(job.similarity)) ?? 0) + 1);
    say("| Bucket | Jobs |");
    say("|:--|--:|");
    for (const [bucket, n] of [...all].sort().reverse()) say(`| ${bucket} to ${(Number(bucket) + 0.05).toFixed(2)} | ${n} |`);
    const lost = new Map<string, number>();
    for (const r of results)
      for (const { similarity } of r.onlyStandard) {
        const bucket = similarity < 0.6 ? "<0.60" : bucketOf(similarity);
        lost.set(bucket, (lost.get(bucket) ?? 0) + 1);
      }
    say();
    say(`Jobs only the old method finds, by their best embedding similarity: ${histogramLine(lost)}`);

    say();
    say("#### Evidence for the cut-offs: what each band below 0.80 holds, from every job (most common titles)");
    for (const r of results) {
      say();
      say(`${r.user.label} (${r.user.roles.join(", ")}):`);
      for (const band of r.bands) say(`- ${band.low.toFixed(2)} to ${band.high.toFixed(2)}: ${band.total} jobs. ${band.sample.join("; ")}`);
    }
    console.log(out.join("\n"));
  } finally {
    await client.query("rollback");
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
