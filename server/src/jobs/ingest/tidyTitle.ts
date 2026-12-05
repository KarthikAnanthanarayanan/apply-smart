// A job title as employers type it, tidied once as the job is fetched: without the shouting, stars, exclamation marks
// and calls to action that sell the ad ("**URGENT START**", "APPLY NOW!!", "Hiring now"), and in title case when it's
// all capitals. Words that name the job stay, even ones that look like noise elsewhere ("Urgent Care Nurse", "New
// Business Manager"): only a tag is removed.

const CALLS_TO_ACTION = [
  /\bapply (now|today)\b/gi,
  /\b(now hiring|hiring now|we'?re hiring)( for \d{4})?\b/gi,
  /\b(immediate(ly)?|asap) start\b|\bstart (immediately|asap|now)\b/gi,
  /\burgent(ly)?\s+(start|hire|hiring|requirement|required|need(ed)?|vacancy|role|position|opening)\b/gi,
  /\b(URGENT(LY)?|NEW)\b(?=\s*[!:\-–|*\])]|\s*$)/g, // a capitalised tag: "URGENT!", "NEW:", "- URGENT"
  /^\s*(urgent(ly)?|new)\s*[!:\-–|]+/gi, // "Urgent: ...", "New - ..."
  /[([]\s*(urgent|new|hot|immediate start)\s*[)\]]/gi, // "(Urgent)", "[NEW]"
];
// Exclamation marks go where they end the title or a part of it; one inside a sentence ("Explore! Chefs wanted") stays.
const DECORATION = /\*+|!+(?=\s*([-–—|:)\]]|$))|[★☆✨🔥⭐️💥🚨📣👉✅💰💸🌟]+/gu;
const DANGLING = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;

// Short words that are words, not acronyms, when a shouted title is put in title case.
const SHORT_WORDS = new Set([
  "mid",
  "day",
  "top",
  "key",
  "new",
  "old",
  "art",
  "law",
  "car",
  "bus",
  "sea",
  "air",
  "gas",
  "oil",
  "pay",
  "job",
  "all",
  "one",
  "two",
  "own",
  "dog",
  "cat",
  "pet",
  "spa",
  "gym",
  "bar",
  "fit",
  "tax",
  "aid",
  "net",
  "web",
  "end",
  "box",
  "van",
  "cab",
  "zoo",
  "toy",
  "ice",
  "pub",
  "hub",
]);
const MINOR = new Set(["and", "of", "for", "the", "in", "at", "to", "a", "an", "on", "or", "with", "by", "from"]);

export function tidyTitle(title: string): string {
  let tidy = title;
  for (const pattern of CALLS_TO_ACTION) tidy = tidy.replace(pattern, " ");
  tidy = tidy.replace(DECORATION, " ").replace(/\(\s*\)|\[\s*\]/g, " ");
  tidy = tidy
    .replace(/\s{2,}/g, " ")
    .replace(DANGLING, "")
    .trim();
  // A separator left between two removed tags: "Driver - - Sydney".
  tidy = tidy.replace(/(\s[-–—|])(\s[-–—|])+\s/g, "$1 ");
  if (isShouting(tidy)) tidy = titleCase(tidy);
  return tidy || title.trim();
}

// All capitals, with at least one word long enough to be a word rather than an acronym ("CRA II/ SCRA" isn't shouting).
function isShouting(title: string): boolean {
  const letters = title.replace(/[^\p{L}]/gu, "");
  return letters === letters.toUpperCase() && letters !== letters.toLowerCase() && /\p{L}{5,}/u.test(title);
}

// Title case, keeping short capitalised words that aren't ordinary words as the acronyms they are ("AM", "PTE", "HR").
function titleCase(title: string): string {
  let first = true;
  return title.replace(/\p{L}[\p{L}']*/gu, (word) => {
    const lower = word.toLowerCase();
    const isFirst = first;
    first = false;
    if (word.length <= 3 && !SHORT_WORDS.has(lower) && !MINOR.has(lower)) return word;
    if (!isFirst && MINOR.has(lower)) return lower;
    return lower[0]!.toUpperCase() + lower.slice(1);
  });
}
