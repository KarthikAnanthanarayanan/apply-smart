import { z } from "zod";
import type { JobFilterArgs } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/errors.js";

const MAX_WORDS = 8;

// jobs.state holds full names; the page sends codes.
const STATE_NAMES = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
} as const;
const STATES = Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[];
const MODES = ["on_site", "hybrid", "remote"] as const;
const TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;

const FiltersSchema = z.object({
  q: z.string().max(300, { message: "q can be at most 300 characters." }).optional(),
  state: z.array(z.enum(STATES, { message: `state must be one of ${STATES.join(", ")}.` })).max(STATES.length),
  mode: z.array(z.enum(MODES, { message: `mode must be one of ${MODES.join(", ")}.` })).max(MODES.length),
  type: z.array(z.enum(TYPES, { message: `type must be one of ${TYPES.join(", ")}.` })).max(TYPES.length),
});

// The keyword filter in ?q= (every word must start a word of the job's title or company name), and the job filters in ?state=,
// ?mode= and ?type=, each repeated for each value on: any value of one passes, and every filter given must pass.
export function readJobFilters(
  query: Record<string, string[] | undefined>,
): { ok: true; args: JobFilterArgs; key: string } | { ok: false; reason: string } {
  const parsed = FiltersSchema.safeParse({ q: query.q?.at(-1), state: query.state ?? [], mode: query.mode ?? [], type: query.type ?? [] });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  // Split on spaces and punctuation, keeping words like C#, C++, .NET and Node.js.
  const words = [
    ...new Set(
      (parsed.data.q ?? "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}+#.&'-]+/u)
        .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
        .filter((word) => word.length > 0),
    ),
  ].slice(0, MAX_WORDS);
  const { state, mode, type } = parsed.data;
  const args: JobFilterArgs = {
    // Each word at the start of a word: "art" finds "Art Director", not "Partner".
    p_words: words.length ? words.map((word) => `(^|\\W)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : null,
    p_states: state.length ? [...new Set(state)].sort().map((code) => STATE_NAMES[code]) : null,
    p_modes: mode.length ? [...new Set(mode)].sort() : null,
    p_types: type.length ? [...new Set(type)].sort() : null,
  };
  return { ok: true, args, key: JSON.stringify(args) };
}
