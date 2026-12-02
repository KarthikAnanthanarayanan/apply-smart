import type { ResumeProfile } from "../resumes/profile.js";

// One scoring key's notes as the feed shows them. A fixed entry (from the cache) is counted but never changed.
export interface FeedNotes {
  key: string;
  score: number;
  matches: string[];
  checks: string[];
  ad: string; // the title and ad Gemini scored
  fixed: boolean;
}

export const MAX_REPEATS = 2; // a note, or its opening, on at most this many scoring keys
const OPENING_WORDS = 4;
const COMMON_SHARE = 0.5; // an ad word in more than this share of the feed's ads says nothing about one job
const COMMON_MIN_ADS = 3; // and in more than this many of them

// Words that say nothing about a particular job or resume.
const FILLER = new Set(
  `about also apply applying asks asked asking based being both bring brings candidate candidates company covers
  current daily demonstrated does doing each ensure every experience experienced first from good have having help
  including into just keen know like looking make many more most much must need needed needs only other over part
  people plus position preferred provide quite really relevant require required requirement requirements requires
  resume role roles same show shows skill skills some strong such team than that their them then there these they
  this those through under used using very want wants well were what when where which while will with within work
  worked working would year years your youre youve you'll you've they're it's isn't they've
  a an and are as at be but by can for has in is it its of on or our the to up us we you all any are can did get got
  had her him his how new not now one out own see she two who why yet youll theyre isnt theyve dont`.split(/\s+/),
);

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, "")
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((word) => word.length >= 2 && !FILLER.has(word));

const squash = (text: string) => text.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const opening = (note: string) => squash(note).split(" ").slice(0, OPENING_WORDS).join(" ");

// The names a match can point to on their resume: employers, roles, projects, tools, skills and qualifications.
export function resumeTerms(resume: ResumeProfile): string[] {
  const terms = [
    ...resume.experience.flatMap((role) => [role.company ?? "", role.title]),
    ...resume.projects.flatMap((project) => [project.name, ...project.tools]),
    ...resume.skills,
    ...resume.education.flatMap((entry) => entry.split(/[,()|–—-]/)),
  ];
  return [...new Set(terms.map(squash).filter((term) => term.length >= 2 && !FILLER.has(term)))];
}

const mentions = (note: string, term: string) => ` ${squash(note)} `.includes(` ${term} `);

// Why a note isn't personal to this job, or null when it is: a match names something from their resume and something
// this job's ad asks for that most of the feed's ads don't; a check names such a thing from the ad.
export function genericProblem(
  note: string,
  kind: "match" | "check",
  ad: string,
  terms: string[],
  common: Set<string>,
): string | null {
  if (kind === "match" && !terms.some((term) => mentions(note, term)))
    return "names nothing from their resume: say which project, employer, course or tool";
  const adWords = new Set(words(ad));
  if (!words(note).some((word) => adWords.has(word) && !common.has(word)))
    return "could be pasted onto any of their jobs: tie it to something this job's ad asks for";
  return null;
}

// Ad words that appear in more than COMMON_SHARE of the feed's ads, and in more than COMMON_MIN_ADS of them.
export function commonWords(ads: string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const ad of ads) for (const word of new Set(words(ad))) counts.set(word, (counts.get(word) ?? 0) + 1);
  return new Set(
    [...counts].filter(([, count]) => count > Math.max(COMMON_MIN_ADS, ads.length * COMMON_SHARE)).map(([word]) => word),
  );
}

// The openings on MAX_REPEATS scoring keys or more once the problem notes are taken out, for rewrites to avoid.
export function usedUpOpenings(feed: FeedNotes[], problems: Map<string, Map<string, string>>): string[] {
  const counts = new Map<string, number>();
  for (const entry of feed)
    for (const note of [...entry.matches, ...entry.checks])
      if (!problems.get(entry.key)?.has(note)) counts.set(opening(note), (counts.get(opening(note)) ?? 0) + 1);
  return [...counts].filter(([, count]) => count >= MAX_REPEATS).map(([start]) => start).sort();
}

// The notes, by scoring key, that aren't personal to their job or that repeat across the feed: the same note, or the
// same opening, on more than MAX_REPEATS scoring keys. The feed is read best score first (then by key), so the best
// jobs keep their notes and later ones give way. Fixed entries are counted first and never named.
export function varietyProblems(feed: FeedNotes[], terms: string[]): Map<string, Map<string, string>> {
  const common = commonWords(feed.map((entry) => entry.ad));
  const seen = new Map<string, number>();
  const opened = new Map<string, number>();
  const count = (note: string) => {
    seen.set(squash(note), (seen.get(squash(note)) ?? 0) + 1);
    opened.set(opening(note), (opened.get(opening(note)) ?? 0) + 1);
  };
  const ordered = [...feed].sort((a, b) => Number(b.fixed) - Number(a.fixed) || b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const problems = new Map<string, Map<string, string>>();
  for (const entry of ordered) {
    const notes = [...entry.matches.map((note) => [note, "match"] as const), ...entry.checks.map((note) => [note, "check"] as const)];
    for (const [note, kind] of notes) {
      if (entry.fixed) {
        count(note);
        continue;
      }
      const problem =
        (seen.get(squash(note)) ?? 0) >= MAX_REPEATS
          ? `is word for word on ${MAX_REPEATS} other jobs already`
          : (opened.get(opening(note)) ?? 0) >= MAX_REPEATS
            ? `opens the same way ("${opening(note)}…") as notes on ${MAX_REPEATS} other jobs`
            : genericProblem(note, kind, entry.ad, terms, common);
      if (problem) problems.set(entry.key, (problems.get(entry.key) ?? new Map()).set(note, problem));
      else count(note);
    }
  }
  return problems;
}
