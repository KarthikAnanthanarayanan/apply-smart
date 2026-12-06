// A normalised title without its stage and seniority words: "graduate software engineer" and "senior software
// engineer" are both "software engineer". Titles are compared with roles on this, so a role matches a job of any level;
// the level is judged apart, from the title's words and the ad (jobFacts). A title of nothing but such words ("graduate
// program", "team leader") is kept whole. What the words leave behind goes too: a joining word they started
// ("intermediate and senior developers" is "developers") and an alternative they made the same as the one before it
// ("finance manager/senior finance manager" is "finance manager").

const STAGE_PHRASE =
  /\b(graduate|grad|internship|intern|vacation|summer|cadet|cadetship|trainee|traineeship|apprentice|apprenticeship|early careers?|school leavers?)\s+(program(me)?s?|schemes?|intakes?|roles?|positions?|opportunit(y|ies)|students?|placements?)\b/g;

const WORDS = [
  "new grad",
  "graduates?",
  "grads?",
  "early careers?",
  "school leavers?",
  "school[- ]based",
  "entry[- ]level",
  "junior",
  "jnr",
  "jr",
  "interns?",
  "internships?",
  "vacationers?",
  "trainees?",
  "traineeships?",
  "apprentices?",
  "apprenticeships?",
  "cadets?",
  "cadetships?",
  "mid[- ]level",
  "intermediate",
  "experienced",
  "senior",
  "snr",
  "sr",
  "leading hand",
  "team lead(er)?",
  "lead(?![ -](generation|gen|qualification))",
  "principal",
  "head of",
  "(level|grade|band) ?\\d+",
  "i|ii|iii|iv",
  "20[2-3]\\d(/\\d{2,4})?",
];

const STAGE_WORDS = new RegExp(`(?<![\\w-])(${WORDS.join("|")})(?![\\w-])`, "g");
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]/g;
const SEPARATOR = /\s*([-–—|/,:&+])\s*(?=[-–—|/,:&+]|$)|^\s*[-–—|/,:&+]\s*|^(and|or) /g;
const SAME_ALTERNATIVE = /\b([a-z][\w&' ]*?)\s*\/\s*\1\b/g;

export function baseTitle(normalised: string): string {
  const stripped = normalised.replace(STAGE_PHRASE, " ").replace(STAGE_WORDS, " ").replace(EMPTY_BRACKETS, " ").replace(/\s+/g, " ").trim();
  let tidy = stripped;
  for (let before = ""; before !== tidy; ) {
    before = tidy;
    tidy = tidy.replace(SEPARATOR, " ").replace(SAME_ALTERNATIVE, "$1").replace(/\s+/g, " ").trim();
  }
  return /[a-z]/.test(tidy) ? tidy : normalised;
}
