import { z } from "zod";
import { supabase } from "../../../database/queries/client.js";
import { embedQuery } from "../embeddings/embeddings.js";
import { isDailyQuotaError } from "../services/gemini/client.js";
import { runOnDemand } from "../services/gemini/priority.js";
import { errorMessage, validationMessage } from "../errors.js";

const SearchQuerySchema = z.object({
  q: z
    .string({ message: "q is the text to search for." })
    .trim()
    .min(1, { message: "q is the text to search for." })
    .max(200, { message: "q can be at most 200 characters." }),
  limit: z.coerce
    .number({ message: "limit must be a number." })
    .int({ message: "limit must be a whole number." })
    .min(1, { message: "limit must be at least 1." })
    .max(50, { message: "limit must be at most 50." })
    .default(20),
});

export interface SearchResult {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  applyUrl: string | null;
  matchScore: number;
  status: string | null;
  reasons: string[];
  checks: string[];
}

export type SearchPage = { ok: true; results: SearchResult[] } | { ok: false; reason: string };

export type SearchRows = (args: { userId: string; q: string; limit: number }) => Promise<MatchSearchResult[]>;

// The user's matches for query (the request's q and limit), most relevant first.
export async function searchUserMatches(
  userId: string,
  query: unknown,
  search: SearchRows = ({ userId: id, q, limit }) => searchMatches(id, q, limit),
): Promise<SearchPage> {
  const parsed = SearchQuerySchema.safeParse(query);
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const rows = await search({ userId, q: parsed.data.q, limit: parsed.data.limit });
  return {
    ok: true,
    results: rows.map((row) => ({
      jobId: row.job_id,
      title: row.title,
      company: row.company_name,
      city: row.city,
      state: row.state,
      remote: row.remote,
      applyUrl: row.apply_url,
      matchScore: row.match_score,
      status: row.status,
      reasons: row.gemini_reasons,
      checks: row.gemini_checks,
    })),
  };
}

interface MatchSearchResult {
  job_id: string;
  title: string;
  company_name: string | null;
  city: string | null;
  state: string | null;
  remote: boolean;
  apply_url: string | null;
  match_score: number;
  status: string | null;
  gemini_reasons: string[];
  gemini_checks: string[];
  text_rank: number;
  similarity: number | null;
  score: number;
}

// Searches the user's matches with search_matches, by words and by meaning. When the query can't be embedded the search
// still runs on words alone.
export async function searchMatches(
  userId: string,
  query: string,
  limit = 20,
): Promise<MatchSearchResult[]> {
  let embedding: string | null = null;
  try {
    embedding = await runOnDemand(() => embedQuery(query));
  } catch (err) {
    if (!isDailyQuotaError(err))
      console.warn(`embedding the search "${query}" failed, searching words only:`, errorMessage(err));
  }
  const { data, error } = await supabase.rpc("search_matches", {
    p_user_id: userId,
    p_query: query,
    p_query_embedding: embedding,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not search matches: ${error.message}`);
  return data as MatchSearchResult[];
}
