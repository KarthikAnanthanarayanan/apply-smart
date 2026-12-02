import { z } from "zod";
import type { JobFilterArgs } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/errors.js";

const MAX_WORDS = 8;

const FiltersSchema = z.object({
  q: z.string().max(300, { message: "q can be at most 300 characters." }).optional(),
});

type JobFilters = { ok: true; args: JobFilterArgs; key: string } | { ok: false; reason: string };

// The keyword filter in ?q=: every word must appear in the job's title or company name.
export function readJobFilters(query: Record<string, string[] | undefined>): JobFilters {
  const parsed = FiltersSchema.safeParse({ q: query.q?.at(-1) });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const words = [...new Set(searchWords(parsed.data.q ?? ""))].slice(0, MAX_WORDS);
  const args: JobFilterArgs = { p_words: words.length ? words.map((word) => `%${word}%`) : null };
  return { ok: true, args, key: JSON.stringify(args) };
}

export function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.&'-]+/u)
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((word) => word.length > 0);
}
