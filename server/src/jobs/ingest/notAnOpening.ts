import { jobDescription } from "./jobDescription.js";

// A posting that isn't one open job: an expression of interest, a talent pool or community, or a general application.
const NOT_AN_OPENING_TITLE =
  /expressions? of interest|\beoi\b|\btalent (pool|community|network|pipeline|bank)\b|\bregister(ing)? (your )?interest\b|\bgeneral (application|expression)|\bfuture (opportunities|roles|vacancies)\b|\b(casual|sessional) (academic|professional) register\b|\b(open|speculative|unsolicited) applications?\b|\bdon'?t see (what|the role|a role)\b|\bevergreen\b|^\W*internal\s*[:|-]|\binternal referrals?\b/i;

// An ad that says it no longer takes applications. "Evaluated until the position has been filled" and "not accepting
// applications from third party services" are open jobs, so only these exact forms count.
const CLOSED_DESCRIPTION = [
  /\bapplications\b[^.\n]{0,60}?\b(are|have) (now |currently )?(closed|ended)\b/i,
  /\bthis (role|position|job|vacancy|posting) (is (now )?closed|has (now )?(been filled|closed))\b/i,
  /\bno longer (accepting|taking|receiving) applications\b/i,
];

const MAX_DESCRIPTION_CHARS = 50_000;

const CLOSING =
  /\b(?:(?:applications?|ads?|adverts?|advertisements?|job|role|position|posting|vacancy)\s+(?:will\s+)?(?:close|closes|closing)|closing date)\b([^\n]{0,80})/gi;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = `(${MONTHS.join("|")})[a-z]*`;
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH},?\\s+(\\d{4})\\b`, "i");
const MONTH_DAY_YEAR = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "i");
const NUMERIC_DATE = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/;
const CLOSED_AFTER_MS = 2 * 24 * 60 * 60_000;

export function isNotAnOpeningTitle(title: string): boolean {
  return NOT_AN_OPENING_TITLE.test(title);
}

export function saysApplicationsClosed(raw: unknown, now = Date.now()): boolean {
  const text = jobDescription(raw, MAX_DESCRIPTION_CHARS);
  if (CLOSED_DESCRIPTION.some((pattern) => pattern.test(text))) return true;
  return [...text.matchAll(CLOSING)].some(([, after]) => {
    const closes = closingDate(after!);
    return closes !== null && now - closes > CLOSED_AFTER_MS;
  });
}

function closingDate(text: string): number | null {
  const dayFirst = text.match(DAY_MONTH_YEAR);
  if (dayFirst) return validDate(Number(dayFirst[3]), MONTHS.indexOf(dayFirst[2]!.toLowerCase()), Number(dayFirst[1]));
  const monthFirst = text.match(MONTH_DAY_YEAR);
  if (monthFirst) return validDate(Number(monthFirst[3]), MONTHS.indexOf(monthFirst[1]!.toLowerCase()), Number(monthFirst[2]));
  const numeric = text.match(NUMERIC_DATE);
  if (numeric) return validDate(Number(numeric[3]), Number(numeric[2]) - 1, Number(numeric[1]));
  return null;
}

function validDate(year: number, month: number, day: number): number | null {
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCMonth() === month && date.getUTCDate() === day ? date.getTime() : null;
}
