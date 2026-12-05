import { baseTitle } from "../jobs/ingest/baseTitle.js";
import type { Credential, JobFacts } from "../jobs/ingest/jobFacts.js";
import type { Level } from "../resumes/profile.js";

// Rule-based signals the match model weighs beside its embedding similarities (matchFormula.ts), read from a job's
// title and facts and from the user's roles: the words of a title, its field, and the one-line summary whose embedding
// role_match compares. Nothing here calls an AI model. The model was fitted on these as they are: a change to any of
// them means retraining and, for a job's, saving every job again (bump READ_VERSION in
// jobContent.ts).

// ---- Title words ----

// Words that say nothing about the occupation: joining words, places, and how or where the work is done.
const NOISE = new Set(
  (
    "a an and & the of for in at on to with by or from as per via " +
    "sydney melbourne brisbane perth adelaide hobart darwin canberra newcastle wollongong geelong gold coast sunshine " +
    "parramatta cbd nsw vic qld wa sa tas nt act australia australian metro regional remote hybrid onsite site based " +
    "contract permanent temporary temp casual full part time fixed term ongoing month months week weeks immediate start " +
    "position role opportunity opportunities job vacancy multiple various new team"
  ).split(" "),
);

// The meaningful words of a normalised title without its stage and seniority words (baseTitle), each in a singular
// form: "graduate software engineers - sydney" is ["software", "engineer"]. A title of nothing but noise gives [].
export function titleWords(normalised: string): string[] {
  const words = baseTitle(normalised)
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter((word) => word.length > 1 && !NOISE.has(word) && !/^\d+$/.test(word))
    .map(singular);
  return [...new Set(words)];
}

function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !/(ss|us|is|ics)$/.test(word)) return word.slice(0, -1);
  return word;
}

// Words that name a kind of work found in many fields, or a student stage, rather than the field itself: "engineer" is in
// "software engineer" and "research engineer" alike. A title's core words are the rest.
const GENERIC_TITLE_WORDS = new Set(
  (
    "engineer engineering developer development analyst intern internship graduate grad trainee cadet student " +
    "program programme officer assistant associate specialist consultant coordinator technician"
  ).split(" "),
);

// The words of a title (titleWords) that say which field it is in: "software engineer" is ["software"].
export function coreWords(words: readonly string[]): string[] {
  return words.filter((word) => !GENERIC_TITLE_WORDS.has(word));
}

// The share of the role's words the job's title has: 1 when it names every one of them, 0 when it shares none.
export function wordOverlap(roleWords: readonly string[], jobWords: readonly string[]): number {
  if (roleWords.length === 0) return 0;
  const job = new Set(jobWords);
  return roleWords.filter((word) => job.has(word)).length / roleWords.length;
}

// ---- Field ----

const FIELDS = ["tech", "health", "trades", "business", "marketing", "education", "hospitality", "design", "engineering", "other"] as const;
export type Field = (typeof FIELDS)[number];

// Tried in order on a title: the first that matches gives its field.
const FIELD_PATTERNS: [Field, RegExp][] = [
  ["engineering", /\b(mechanical|electrical|civil|structural|hydraulic|hvac|piping) (designer|drafter|draftsperson|draughtsperson)\b/],
  [
    "tech",
    /\b(software|developer|programmer|devops|dev ops|sre|site reliability|cloud|data (engineer|scientist|analyst|analytics|architect)|analytics|machine learning|ml|ai|artificial intelligence|cyber|security (analyst|engineer)|network (engineer|administrator)|systems? (administrator|engineer|analyst)|it|ict|help ?desk|service desk|full ?stack|front ?end|back ?end|frontend|backend|qa|tester|test (analyst|engineer)|database|dba|solutions? architect|cloud architect|enterprise architect|product (manager|owner|analyst)|scrum master|technical support|salesforce|business intelligence|bi (developer|analyst)|web developer|mobile|ios|android|platform engineer|data)\b/,
  ],
  [
    "health",
    /\b(nurse|nurses|nursing|rn|midwi\w*|sonograph\w*|radiograph\w*|medical imaging|physio\w*|occupational therapist|psycholog\w*|pharmac\w*|doctor|medical officer|registrar|gp|general practitioner|dent(al|ist)|clinic(al|ian)|patient|aged care|disability|support worker|care worker|allied health|patholog\w*|dietitian|paramedic|audiolog\w*|optometr\w*|podiatr\w*|health|hospital|theatre|anaesthe\w*|mental health|counsell?or|social worker|carer|personal care)\b/,
  ],
  [
    "education",
    /\b(teacher|teachers|teaching|educator|tutor|lecturer|school|early childhood|childcare|child care|trainer and assessor|learning support|curriculum|education|educational|student support|academic)\b/,
  ],
  [
    "hospitality",
    /\b(chef|chefs|cook|cooks|barista|waiter|waitress|bartender|bar|hospitality|restaurant|venue|hotel|f&b|food and beverage|kitchen|front office|housekeep\w*|concierge|catering|cafe|café|duty manager|gaming|sommelier|host|wait staff|food service|banquet|events? (and|&) functions|functions|resort|pub|club)\b/,
  ],
  [
    "engineering",
    /\b((civil|structural|mechanical|geotechnical|electrical|chemical|mining|process|project|site|building services|water|environmental|traffic|transport|design|maintenance|reliability|manufacturing|hydraulic|fire|acoustic|mechatronics?|aerospace|automotive|materials|industrial|production|asset|rail|pavement|drainage|stormwater|hvac|power|systems) engineer\w*|engineer\w*|engineering|drafter|draftsperson|draughtsperson|cad|surveyor|building services)\b/,
  ],
  [
    "trades",
    /\b(electrician|sparky|electrical|plumb\w*|carpent\w*|joiner|fitter|mechanic|boilermaker|welder|fabricator|technician|leading hand|apprentice|tradesperson|trades?|labourer|refrigeration|air ?conditioning|glazier|painter|tiler|bricklayer|plasterer|roofer|scaffold\w*|rigger|crane|operator|machinist|locksmith|landscap\w*|gardener|arborist|concret\w*|formwork|linesworker|cabler|diesel|panel beater|installer|foreman|driver|forklift|warehouse|storeperson)\b/,
  ],
  [
    "design",
    /\b(graphic|ux|ui|visual|brand|motion|communication|packaging|digital|web|presentation|creative|product|multimedia) designer\b|\bdesigner\b|\billustrator\b|\bart director\b|\bcreative (director|lead)\b|\banimator\b|\bartworker\b|\bfinished artist\b/,
  ],
  [
    "marketing",
    /\b(marketing|marketer|communications|comms|social media|content|copywriter|brand|campaigns?|seo|sem|public relations|pr|media|events?|partnerships|sponsorship|digital|growth|crm)\b/,
  ],
  [
    "business",
    /\b(accountant|accounting|accounts|finance|financial|bookkeep\w*|payroll|audit\w*|tax|business analyst|analyst|administrat\w*|admin|receptionist|office|hr|human resources|recruit\w*|talent|people|sales|account (manager|executive)|business development|customer|operations|project (manager|coordinator|officer)|procurement|purchasing|consultant|advis[eo]r|legal|lawyer|solicitor|paralegal|insurance|bank\w*|credit|compliance|risk|logistics|supply chain|assistant|clerk|officer|manager|coordinator|executive|treasury|investment|actuar\w*|economist|policy)\b/,
  ],
];

// The field a title belongs to, from its words alone.
export function titleField(normalised: string): Field {
  const title = normalised.toLowerCase();
  for (const [field, pattern] of FIELD_PATTERNS) if (pattern.test(title)) return field;
  return "other";
}

// ---- Summaries ----

const CREDENTIAL_NAMES: Record<Credential, string> = {
  ahpra: "AHPRA registration",
  cpa_ca: "CPA or CA",
  electrical_licence: "electrical licence",
  white_card: "white card",
  driver_licence: "driver licence",
  forklift_licence: "forklift licence",
  rsa: "RSA",
  teacher_registration: "teacher registration",
  practising_certificate: "practising certificate",
  security_clearance: "security clearance",
  police_check: "police check",
  wwcc: "working with children check",
  ndis_screening: "NDIS screening",
};

function summary(title: string, level: string, credentials: readonly Credential[]): string {
  const base = baseTitle(title.toLowerCase());
  const musts =
    credentials.length > 0
      ? [...credentials]
          .sort()
          .map((key) => CREDENTIAL_NAMES[key])
          .join(", ")
      : "none";
  return `Role: ${base}. Field: ${titleField(title)}. Level: ${level}. Must-haves: ${musts}.`;
}

// The words a summary gives seniority in, by grade (factChecks.ts: personGrade): finer than a level, so a junior and a
// lead read apart from a new starter and a senior.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// What a job's summary embedding is made from: its title without stage and seniority words, its field, its level (a
// senior job leading a team or an organisation as lead or executive) and the credentials it requires. Jobs alike in all
// four share one text, so one embedding. An internship's or graduate program's title is cut to the role it names first
// (stageRoleTitle), so it reads as near the role a student wants as that role's plain job does.
export function jobSummaryText(normalisedTitle: string, facts: JobFacts): string {
  const level = facts.leads === "exec" ? "executive" : (facts.leads ?? facts.level ?? "any");
  const title = facts.stage ? stageRoleTitle(normalisedTitle) : normalisedTitle;
  return summary(title, level, facts.credentials ?? []);
}

// Words that, alone, name no role in a student program's title: when it is, what season and year, and the program.
const PROGRAM_FILLER = new Set(
  (
    "summer winter seasonal vacation vacationer program programme intake scheme placement student students cadet " +
    "cadetship clerk clerkship work integrated learning wil career careers pathway pathways expression expressions " +
    "interest eoi graduate graduates grad grads undergraduate undergraduates intern interns internship internships " +
    "trainee new early opportunity opportunities identified rotational"
  ).split(" "),
);
// Lead-ins left once the stage words go: "internship for a software engineer" is "for a software engineer".
const LEAD_IN = /^(?:(?:for|in|as|with|at)\s+)?(?:an?|the)\s+|^(?:for|in|as|with|new)\s+/;
const PLACE_BASED = /\s+based$/;

// The role an internship or graduate program names, without the program around it (a normalised title): its brackets
// go, and of the parts between separators ("|", " - ", ",", ":") the first that names a role is kept, without its stage
// words or lead-in. "internship for a software engineer (algorithms) - newcastle based" is "software engineer", and
// "summer 2027 internship - hydrocarbons" is "hydrocarbons". A title naming no role is read as baseTitle reads it.
export function stageRoleTitle(normalised: string): string {
  const parts = normalised
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .split(/\s*[|,:–—]\s*|\s+-\s*|\s*-\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const role = baseTitle(part).replace(LEAD_IN, "").replace(PLACE_BASED, "").trim();
    const named = titleWords(role).filter((word) => !PROGRAM_FILLER.has(word));
    if (named.length > 0) return role;
  }
  return baseTitle(normalised);
}

// The same for one of a user's roles: the role, its field, the user's grade and the credentials they hold.
export function roleSummaryText(normalisedRole: string, grade: number, credentials: Iterable<Credential>): string {
  return summary(normalisedRole, GRADE_WORDS[grade] ?? "any", [...credentials]);
}

// ---- A user's roles ----

export interface RoleSignals {
  words: string[];
  field: Field;
  summary: string;
}

// What the shortlist compares each of a user's roles (normalised) with: its words, its field and its summary.
export function roleSignals(roles: readonly string[], grade: number, credentials: Iterable<Credential>): RoleSignals[] {
  const held = [...credentials];
  return roles.map((role) => ({ words: titleWords(role), field: titleField(role), summary: roleSummaryText(role, grade, held) }));
}
