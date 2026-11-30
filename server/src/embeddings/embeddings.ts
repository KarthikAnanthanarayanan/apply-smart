import { supabase } from "../../../database/queries/client.js";
import {
  embedContent,
  isDailyQuotaError,
  embedBatchSize,
} from "../services/gemini/client.js";
import {
  ResumeProfileSchema,
  type ResumeProfile,
} from "../services/resume/profile.js";
import {
  jobText,
  queryText,
  resumeText,
  standardTitleText,
  titleText,
  toVector,
} from "./texts.js";
import { errorMessage } from "../errors.js";

const PAGE_SIZE = 500; // rows read per page while looking for ones to embed
const LOOKUP_BATCH_SIZE = 100; // values per .in() filter, keeps the request URL short

interface EmbedResult {
  embedded: number;
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out; the rest are embedded on a later run
}

// Embeds items MAX_EMBED_TEXTS at a time and saves each batch. A failed batch is reported and the rest carry on.
async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  embed: (texts: string[]) => Promise<number[][]> = embedContent,
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = embedBatchSize();
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    try {
      await save(batch, await embed(batch.map(toText)));
      result.embedded += batch.length;
    } catch (err) {
      // Not an error: the client has logged it, and the rest are embedded on a later run.
      if (isDailyQuotaError(err)) {
        result.quotaReached = true;
        break;
      }
      result.errors.push(
        `${label} ${start + 1}-${start + batch.length}: ${errorMessage(err)}`,
      );
    }
  }
  return result;
}

// Every standard title without an embedding, with its ESCO synonyms as context.
export async function embedStandardTitles(): Promise<EmbedResult> {
  type StandardTitle = { id: string; name: string; esco_synonyms: string[] };
  const titles: StandardTitle[] = [];
  await forEachPage("standard_titles", "id, name, esco_synonyms", (rows) => {
    titles.push(...(rows as StandardTitle[]));
  });
  return embedInBatches(
    titles,
    (t) => standardTitleText(t.name, t.esco_synonyms),
    async (batch, vectors) => {
      const { error } = await supabase.rpc("set_standard_title_embeddings", {
        p_ids: batch.map((t) => t.id),
        p_embeddings: vectors.map(toVector),
      });
      if (error) throw new Error(`saving embeddings failed: ${error.message}`);
    },
    "standard titles",
  );
}

// Adds a title_embeddings row for each normalised title that has none, so a title is embedded once ever.
export async function embedTitles(titles: string[]): Promise<EmbedResult> {
  const known = new Set<string>();
  for (let start = 0; start < titles.length; start += LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabase
      .from("title_embeddings")
      .select("title")
      .in("title", titles.slice(start, start + LOOKUP_BATCH_SIZE));
    if (error)
      throw new Error(`Could not load title embeddings: ${error.message}`);
    for (const row of data) known.add(row.title as string);
  }
  const missing = [...new Set(titles)].filter((t) => !known.has(t));
  return embedInBatches(
    missing,
    titleText,
    async (batch, vectors) => {
      const { error } = await supabase.from("title_embeddings").upsert(
        batch.map((title, i) => ({ title, embedding: toVector(vectors[i]!) })),
        { onConflict: "title", ignoreDuplicates: true },
      );
      if (error) throw new Error(`saving embeddings failed: ${error.message}`);
    },
    "titles",
  );
}

// Every job without an embedding, newest first, so when the day's quota runs out the jobs left are the oldest.
export async function embedMissingJobs(): Promise<EmbedResult> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id")
      .is("embedding", null)
      .order("last_updated", { ascending: false })
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load jobs: ${error.message}`);
    ids.push(...data.map((row) => row.id as string));
    if (data.length < PAGE_SIZE) break;
  }

  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = embedBatchSize();
  for (let start = 0; start < ids.length && !result.quotaReached; start += size) {
    const { data, error } = await supabase
      .from("jobs")
      .select("id, title, raw_data")
      .in("id", ids.slice(start, start + size));
    if (error) throw new Error(`Could not load jobs: ${error.message}`);
    const batch = await embedInBatches(
      data as { id: string; title: string; raw_data: unknown }[],
      jobText,
      async (jobs, vectors) => {
        const { error: saveError } = await supabase.rpc("set_job_embeddings", {
          p_ids: jobs.map((j) => j.id),
          p_embeddings: vectors.map(toVector),
        });
        if (saveError) throw new Error(`saving embeddings failed: ${saveError.message}`);
      },
      `jobs ${start + 1}-${start + data.length}`,
    );
    result.embedded += batch.embedded;
    result.errors.push(...batch.errors);
    result.quotaReached = batch.quotaReached;
  }
  return result;
}

export async function countUnembeddedStandardTitles(): Promise<number> {
  const { count, error } = await supabase
    .from("standard_titles")
    .select("id", { count: "exact", head: true })
    .is("embedding", null);
  if (error) throw new Error(`Could not count standard titles: ${error.message}`);
  return count ?? 0;
}

export async function embedResume(
  resumeId: string,
  profile: ResumeProfile,
): Promise<void> {
  const [vector] = await embedContent([resumeText(profile)]);
  const { error } = await supabase
    .from("resumes")
    .update({ embedding: toVector(vector!) })
    .eq("id", resumeId);
  if (error) throw new Error(`Could not save resume embedding: ${error.message}`);
}

// Embeds the user's latest parsed resume if it has no embedding yet (resumes parsed before embeddings existed).
export async function ensureResumeEmbedding(userId: string): Promise<void> {
  const { data, error } = await supabase
    .from("resumes")
    .select("id, gemini_profile, has_embedding:embedding")
    .eq("user_id", userId)
    .eq("parse_status", "ready")
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  if (!data || data.has_embedding !== null) return;
  const profile = ResumeProfileSchema.safeParse(data.gemini_profile);
  if (profile.success) await embedResume(data.id as string, profile.data);
}

export async function embedQuery(query: string): Promise<string> {
  const [vector] = await embedContent([queryText(query)]);
  return toVector(vector!);
}

// Reads every row of table with no embedding, by id, so rows embedded meanwhile don't shift the pages.
async function forEachPage(
  table: string,
  columns: string,
  onPage: (rows: unknown[]) => void,
): Promise<void> {
  for (let after: string | null = null; ; ) {
    let query = supabase.from(table).select(columns).is("embedding", null);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.order("id").limit(PAGE_SIZE);
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    const rows = data as unknown as { id: string }[];
    onPage(rows);
    if (rows.length < PAGE_SIZE) break;
    after = rows[rows.length - 1]!.id;
  }
}
