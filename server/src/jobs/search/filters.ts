import { z } from "zod";
import type { JobFilterArgs } from "../../../../database/queries/feed.js";
import { australianStateName } from "../location/normalise.js";
import { validationMessage } from "../../shared/errors.js";

export const JOB_TYPES = {
  graduate: { label: "Graduate program", pattern: "\\m(grad|grads|graduate|graduates)\\M" },
  internship: { label: "Internship", pattern: "\\m(intern|interns|internship|internships)\\M" },
  "part-time": { label: "Part-time", pattern: "\\mpart[- ]?time\\M" },
  "full-time": { label: "Full-time", pattern: "\\mfull[- ]?time\\M" },
  "fixed-term": { label: "Fixed-term", pattern: "\\m(contract|fixed[- ]?term|temporary)\\M" },
  casual: { label: "Casual", pattern: "\\mcasual\\M" },
} as const;
export type JobType = keyof typeof JOB_TYPES;

const MAX_WORDS = 8;
const MAX_ROLES = 20;

const list = (values: string[] | undefined) =>
  (values ?? [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);

const FiltersSchema = z.object({
  role: z.array(z.uuid({ message: "role must be a standard title id." })).max(MAX_ROLES, { message: `At most ${MAX_ROLES} roles.` }),
  type: z.array(
    z.enum(Object.keys(JOB_TYPES) as [JobType, ...JobType[]], { message: `type must be one of ${Object.keys(JOB_TYPES).join(", ")}.` }),
  ),
  remote: z.enum(["true", "false"], { message: "remote must be true or false." }).optional(),
  state: z.string().max(60).optional(),
  company: z.string().trim().min(1).max(200, { message: "company can be at most 200 characters." }).optional(),
  q: z.string().max(300, { message: "q can be at most 300 characters." }).optional(),
});

type JobFilters = { ok: true; args: JobFilterArgs; key: string } | { ok: false; reason: string };

export function readJobFilters(query: Record<string, string[] | undefined>): JobFilters {
  const parsed = FiltersSchema.safeParse({
    role: list(query.role),
    type: list(query.type),
    remote: query.remote?.at(-1),
    state: query.state?.at(-1),
    company: query.company?.at(-1),
    q: query.q?.at(-1),
  });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const { role, type, remote, state, company, q } = parsed.data;

  let stateName: string | null = null;
  if (state !== undefined && state.trim()) {
    stateName = australianStateName(state.trim());
    if (!stateName) return { ok: false, reason: `"${state}" isn't an Australian state or territory.` };
  }
  const words = [...new Set(searchWords(q ?? ""))].slice(0, MAX_WORDS);
  const args: JobFilterArgs = {
    p_standard_titles: role.length ? [...new Set(role)].sort() : null,
    p_remote: remote === undefined ? null : remote === "true",
    p_state: stateName,
    p_title_patterns: type.length ? [...new Set(type)].sort().map((t) => JOB_TYPES[t].pattern) : null,
    p_company: company ?? null,
    p_words: words.length ? words.map((word) => `%${word}%`) : null,
  };
  return { ok: true, args, key: JSON.stringify(args) };
}

export function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.&'-]+/u)
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((word) => word.length > 0);
}
