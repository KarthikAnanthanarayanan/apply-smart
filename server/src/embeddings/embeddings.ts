import { supabase } from "../../../database/queries/client.js";
import {
  embedContent,
  isDailyQuotaError,
  MAX_EMBED_TEXTS,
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

const PAGE_SIZE = 500; // rows read per page while looking for ones to embed
const LOOKUP_BATCH_SIZE = 100; // values per .in() filter, keeps the request URL short
const SYNONYM_LOOKUP_IDS = 20; // standard titles per synonym lookup, so the answer stays under PostgREST's 1,000 rows

export interface EmbedResult {
  embedded: number;
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out; the rest are embedded on a later run
}

// Embeds items MAX_EMBED_TEXTS at a time and saves each batch. A failed batch is reported and the rest carry on.
export async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  embed: (texts: string[]) => Promise<number[][]> = embedContent,
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  for (let start = 0; start < items.length; start += MAX_EMBED_TEXTS) {
    const batch = items.slice(start, start + MAX_EMBED_TEXTS);
    try {
      await save(batch, await embed(batch.map(toText)));
      result.embedded += batch.length;
    } catch (err) {
      if (isDailyQuotaError(err)) {
        result.quotaReached = true;
        result.errors.push(
          `${label}: Gemini's daily embedding quota is used up, ${items.length - start} left for a later run`,
        );
        break;
      }
      result.errors.push(
        `${label} ${start + 1}-${start + batch.length}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

// Every standard title without an embedding, with its ESCO synonyms as context.
export async function embedStandardTitles(): Promise<EmbedResult> {
  const titles: { id: string; name: string }[] = [];
  await forEachPage("standard_titles", "id, name", (rows) => {
    titles.push(...(rows as { id: string; name: string }[]));
  });
  if (titles.length === 0) return { embedded: 0, errors: [], quotaReached: false };
  const synonyms = await loadEscoSynonyms(titles.map((t) => t.id));
  return embedInBatches(
    titles,
    (t) => standardTitleText(t.name, synonyms.get(t.id) ?? []),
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

// Jobs saved since the last run (or one company's), which have no embedding yet.
export async function embedNewJobs(companyId?: string): Promise<EmbedResult> {
  type JobToEmbed = { id: string; title: string; raw_data: unknown };
  const jobs: JobToEmbed[] = [];
  await forEachPage(
    "jobs",
    "id, title, raw_data",
    (rows) => {
      jobs.push(...(rows as JobToEmbed[]));
    },
    companyId ? { column: "company_id", value: companyId } : undefined,
  );
  return embedInBatches(
    jobs,
    jobText,
    async (batch, vectors) => {
      const { error } = await supabase.rpc("set_job_embeddings", {
        p_ids: batch.map((j) => j.id),
        p_embeddings: vectors.map(toVector),
      });
      if (error) throw new Error(`saving embeddings failed: ${error.message}`);
    },
    companyId ? `jobs of company ${companyId}` : "jobs",
  );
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
  filter?: { column: string; value: string },
): Promise<void> {
  for (let after: string | null = null; ; ) {
    let query = supabase.from(table).select(columns).is("embedding", null);
    if (filter) query = query.eq(filter.column, filter.value);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.order("id").limit(PAGE_SIZE);
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    const rows = data as unknown as { id: string }[];
    onPage(rows);
    if (rows.length < PAGE_SIZE) break;
    after = rows[rows.length - 1]!.id;
  }
}

// standard_title_id -> its ESCO labels.
async function loadEscoSynonyms(ids: string[]): Promise<Map<string, string[]>> {
  const synonyms = new Map<string, string[]>();
  for (let start = 0; start < ids.length; start += SYNONYM_LOOKUP_IDS) {
    const { data, error } = await supabase
      .from("title_synonyms")
      .select("title, standard_title_id")
      .eq("source", "esco")
      .in("standard_title_id", ids.slice(start, start + SYNONYM_LOOKUP_IDS))
      .order("title");
    if (error) throw new Error(`Could not load synonyms: ${error.message}`);
    for (const row of data) {
      const id = row.standard_title_id as string;
      synonyms.set(id, [...(synonyms.get(id) ?? []), row.title as string]);
    }
  }
  return synonyms;
}
