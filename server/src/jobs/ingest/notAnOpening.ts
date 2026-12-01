import { jobDescription } from "./jobDescription.js";

// A posting that isn't one open job: an expression of interest, a talent pool or community, or a general application.
const NOT_AN_OPENING_TITLE =
  /expressions? of interest|\beoi\b|\btalent (pool|community|network|pipeline|bank)\b|\bregister(ing)? (your )?interest\b|\bgeneral (application|expression)|\bfuture (opportunities|roles|vacancies)\b/i;

// An ad that says it no longer takes applications. "Evaluated until the position has been filled" and "not accepting
// applications from third party services" are open jobs, so only these exact forms count.
const CLOSED_DESCRIPTION = [
  /\bapplications\b[^.\n]{0,60}?\b(are|have) (now |currently )?(closed|ended)\b/i,
  /\bthis (role|position|job|vacancy|posting) (is (now )?closed|has (now )?(been filled|closed))\b/i,
  /\bno longer (accepting|taking|receiving) applications\b/i,
];

const MAX_DESCRIPTION_CHARS = 50_000;

export function isNotAnOpeningTitle(title: string): boolean {
  return NOT_AN_OPENING_TITLE.test(title);
}

export function saysApplicationsClosed(raw: unknown): boolean {
  const text = jobDescription(raw, MAX_DESCRIPTION_CHARS);
  return CLOSED_DESCRIPTION.some((pattern) => pattern.test(text));
}
