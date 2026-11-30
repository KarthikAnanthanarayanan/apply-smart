import { supabase } from "../../../database/queries/client.js";
import { embedQuery } from "../embeddings/embeddings.js";
import { isDailyQuotaError } from "../services/gemini/client.js";
import { runOnDemand } from "../services/gemini/priority.js";
import { errorMessage } from "../errors.js";

export interface MatchSearchResult {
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
