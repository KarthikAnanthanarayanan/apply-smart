import { z } from "zod";
import { LEVELS, type Level } from "../../resumes/profile.js";
import { headingSide } from "./adSections.js";
import { jobDescription } from "./jobDescription.js";
import { PAY_UNITS, readPay, type Pay } from "./pay.js";

// What a job's ad says about who can do it, read by regular expressions as the job is saved and kept in
// raw_data.facts. Each fact is read only from a statement that makes it a requirement: a credential in a desirable
// list or one they can still be "working towards" or "eligible for" is no fact. A fact the ad doesn't state is left
// out, so {} is an ad that states none.

// How senior a title or ad reads, finest first: stored as a level (entry, mid or senior, as profiles have) and, for
// interns and graduates, a stage.
const SENIORITIES = ["intern", "graduate", "entry", "mid", "senior", "lead", "exec"] as const;
type Seniority = (typeof SENIORITIES)[number];

// Whether the job is for students (an internship, vacation program, clerkship, cadetship, placement or work integrated
// learning) or new graduates (a graduate program or intake).
const STAGES = ["internship", "graduate"] as const;
type Stage = (typeof STAGES)[number];
const LEADS = ["lead", "exec"] as const;
type Leads = (typeof LEADS)[number];

const SENIORITY_LEVEL: Record<Seniority, Level> = {
  intern: "entry",
  graduate: "entry",
  entry: "entry",
  mid: "mid",
  senior: "senior",
  lead: "senior",
  exec: "senior",
};
const SENIORITY_STAGE: Partial<Record<Seniority, Stage>> = { intern: "internship", graduate: "graduate" };
// The job types (metadata.ts) that make a stage when the title names none.
const TYPE_STAGE: Record<string, Stage> = { internship: "internship", cadetship: "internship", graduate: "graduate" };

// Licences and registrations a job requires its people to hold, and the checks it runs before they start.
export const CREDENTIALS = [
  "ahpra",
  "cpa_ca",
  "electrical_licence",
  "white_card",
  "driver_licence",
  "forklift_licence",
  "rsa",
  "teacher_registration",
  "practising_certificate",
  "security_clearance",
  "police_check",
  "wwcc",
  "ndis_screening",
] as const;
export type Credential = (typeof CREDENTIALS)[number];

// Checks an employer runs or a candidate gets in days: a statement that they'll be done before starting still makes
// them a requirement.
const CHECKS = new Set<Credential>(["police_check", "wwcc", "ndis_screening"]);

// When candidates must have studied: graduated from..to (inclusive), in their penultimate or final year, or graduated
// within the last recentYears years. Any one of them is enough.
export interface GraduationWindow {
  from?: number;
  to?: number;
  penultimate?: true;
  finalYear?: true;
  recentYears?: number;
}

export interface JobFacts {
  level?: Level;
  stage?: Stage;
  leads?: Leads; // a senior title over people: lead (a team) or exec (head of, director, C-level)

  credentials?: Credential[];
  graduation?: GraduationWindow;
  pay?: Pay; // what the ad says it pays (pay.ts)
}

// Facts as stored: anything unreadable, or a credential this code no longer knows, is dropped rather than failing. A
// job saved before levels and stages has a seniority instead, read as the level and stage it maps to.
const StoredFactsSchema = z.object({
  level: z.enum(LEVELS).optional().catch(undefined),
  stage: z.enum(STAGES).optional().catch(undefined),
  leads: z.enum(LEADS).optional().catch(undefined),
  seniority: z.enum(SENIORITIES).optional().catch(undefined),
  credentials: z
    .array(z.string())
    .optional()
    .catch(undefined)
    .transform((keys) => keys?.filter((key): key is Credential => (CREDENTIALS as readonly string[]).includes(key))),
  graduation: z
    .object({
      from: z.number().int().optional(),
      to: z.number().int().optional(),
      penultimate: z.literal(true).optional(),
      finalYear: z.literal(true).optional(),
      recentYears: z.number().int().positive().optional(),
    })
    .optional()
    .catch(undefined),
  pay: z
    .object({ min: z.number().positive().optional(), max: z.number().positive().optional(), unit: z.enum(PAY_UNITS) })
    .refine((pay) => pay.min !== undefined || pay.max !== undefined)
    .optional()
    .catch(undefined),
});

export function readJobFacts(stored: unknown): JobFacts {
  const parsed = StoredFactsSchema.safeParse(stored ?? {});
  if (!parsed.success) return {};
  const { seniority, credentials, graduation, pay } = parsed.data;
  return compact({
    level: parsed.data.level ?? (seniority && SENIORITY_LEVEL[seniority]),
    stage: parsed.data.stage ?? (seniority && SENIORITY_STAGE[seniority]),
    leads: parsed.data.leads ?? (seniority === "lead" || seniority === "exec" ? seniority : undefined),
    credentials: credentials?.length ? credentials : undefined,
    graduation,
    pay,
  });
}

// The facts of a job with this title, stored board data and job type (metadata.ts). Its stage is its title's or, when
// the title names none, its job type's; a job with a stage is entry level unless its title says otherwise.
export function jobFacts(title: string, raw: unknown, employmentType: string | null = null): JobFacts {
  const statements = adStatements(raw);
  const graduation = graduationWindow(statements);
  const credentials = CREDENTIALS.filter((key) => statements.some((statement) => requiresCredential(statement, key)));
  const graded = seniority(title, textSeniority(statements, graduation));
  const stage = (graded && SENIORITY_STAGE[graded]) ?? (employmentType ? TYPE_STAGE[employmentType] : undefined);
  return compact({
    level: graded ? SENIORITY_LEVEL[graded] : stage ? "entry" : undefined,
    stage,
    leads: graded === "lead" || graded === "exec" ? graded : undefined,
    credentials: credentials.length > 0 ? credentials : undefined,
    graduation,
    pay: readPay(jobDescription(raw, Infinity)) ?? undefined,
  });
}

function compact<T extends object>(facts: T): T {
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;
}

// ---- The ad as statements ----

type Side = "requires" | "involves" | "opening";

// One sentence of the ad, with the section it's in: what the job requires, what it involves, or the opening before any
// heading. desirable: under a heading for what's only wanted ("Desirable", "Nice to have").
interface Statement {
  text: string;
  side: Side;
  desirable: boolean;
}

const DESIRABLE_HEADING = /^\W*(desirabl\w*|preferred|nice[- ]to[- ]haves?|bonus( points)?|highly regarded|advantageous|ideally)\b/i;
// A sentence ends at ., ! or ? before a capital, except after an abbreviation.
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc|incl|approx|no|vs|dr|mr|ms|mrs|st|min|max))(?<=[.!?])\s+(?=["“'(]?[A-Z0-9])/;
const BULLET = /^\s*[-•*●▪◦·–]\s*/;
// Equal opportunity and privacy lines name citizenship, checks and registrations without asking for them.
const NOT_A_REQUIREMENT_LINE =
  /\b(without regard to|regardless of|discriminat\w*|equal (employment )?opportunit\w*|national origin|citizenship status|privacy (policy|statement|collection))\b/i;

function adStatements(raw: unknown): Statement[] {
  const statements: Statement[] = [];
  let side: Side | "boilerplate" = "opening";
  let desirable = false;
  for (const line of jobDescription(raw, Infinity).split("\n")) {
    const text = line.replace(BULLET, "").trim();
    if (!text) continue;
    const heading = headingSide(line);
    if (heading) {
      side = heading;
      desirable = heading === "requires" && DESIRABLE_HEADING.test(text);
    }
    if (side === "boilerplate" || NOT_A_REQUIREMENT_LINE.test(text)) continue;
    for (const sentence of text.split(SENTENCE_END)) if (sentence.trim()) statements.push({ text: sentence.trim(), side, desirable });
  }
  return statements;
}

// ---- Whether a statement makes something a requirement ----

// Only wanted, or only an example.
const SOFT =
  /\b(desirabl\w*|preferr\w*|advantag\w*|highly (regarded|valued|desirable|looked upon)|well regarded|nice[- ]to[- ]have|bonus|ideally|beneficial|a plus|an asset|not (essential|required|mandatory|necessary|needed)|welcome[ds]?|favourabl\w*|favorabl\w*|encourag\w*|may (include|require|be (required|needed|asked))|(will|may|can) (also )?be considered|e\.g\.?|for example|such as|optional|(as|where|if) applicable)(?![\w-])/i;
// Not needed yet: one they can get once hired, or are working towards.
const OBTAINABLE =
  /\b(working towards?|studying towards?|progress(ing)? towards?|willing(ness)? to (obtain|get|complete|undertake|undergo|apply)|abilit(y|ies) to (obtain|get|gain|hold|achieve|undergo)|(able|capable) (to|of) (obtain|get|gain|hold|achieve)\w*|(obtain|obtaining|gain|gaining|get)( and| &) (maintain|retain|hold|keep)|eligib\w* (for|to)|or eligib\w*|prior to (commencement|commencing|starting|your start)|before (commencement|commencing|starting|you start)|(we|we'll|we will|will) (support|assist|help|sponsor|pay|cover|provide|arrange|organise|organize)\b|support (you )?(to|with|in) (obtain|get|gain|complet)|(obtain|obtained|gain|gained) (upon|after|once|within|on)|in the process of|pre-?employment|or (the )?(abilit(y|ies)|eligibility|willingness)|gain and be able|underway|under way|in progress|near(ing)? completion|(partly|partially) (completed|qualified)|(currently )?(undertaking|pursuing|completing)|commenced|(intention|intend\w*|plan\w*) to (undertake|commence|complete|start|study))\b/i;
// Said outright: enough on its own anywhere.
const STRICT = /\b(must|required?|requires|requirement|essential|mandatory|current|valid|hold|holds|holding|unrestricted)\b/i;
// Also enough before any heading, where the requirements of short ads sit.
const STRONG = new RegExp(
  `${STRICT.source}|\\b(you('ll| will)? need|need(s)? to (have|hold|be)|to be considered|necessary|minimum|at least|you have|possess)\\b`,
  "i",
);
// Said so plainly that it outweighs a soft word elsewhere in the sentence, or a desirable heading (that ended a while
// back, or an ad that mixes the two).
const MUST =
  /\b(must|mandatory|essential|required|requirement|condition of (employment|engagement)|(you('ll| will) )?need to (be|have|hold))\b/i;

// The clause of text (between commas, semicolons and brackets) that holds index.
function clauseAt(text: string, index: number): string {
  const before = text.slice(0, index);
  const start = Math.max(...[",", ";", "(", ")"].map((mark) => before.lastIndexOf(mark))) + 1;
  const ends = [",", ";", "(", ")"].map((mark) => text.indexOf(mark, index)).filter((at) => at !== -1);
  return text.slice(start, ends.length > 0 ? Math.min(...ends) : text.length);
}

// An aside that opens with a soft word ("(highly regarded)", "(or willingness to obtain)") is about all the statement;
// any other ("(NV1 or higher preferred)") only about what it's in.
const OPENS_SOFT = new RegExp(`^\\(\\s*(?:(?:a|an|the|or|and|but|is|are|this is)\\s+)*(?:${SOFT.source}|${OBTAINABLE.source}|not\\b)`, "i");

function withoutAsides(text: string, index: number): string {
  return text.replace(/\([^()]*\)/g, (aside, at: number) =>
    (index >= at && index < at + aside.length) || OPENS_SOFT.test(aside) ? aside : " ",
  );
}

// Whether the statement requires what pattern matches at index, rather than only wanting it or naming an example.
function requires(statement: Statement, index: number, obtainableCounts: boolean): boolean {
  const clause = clauseAt(statement.text, index);
  const notYet = (text: string) => SOFT.test(text) || (!obtainableCounts && OBTAINABLE.test(text));
  if (notYet(clause)) return false;
  if (statement.desirable) return MUST.test(clause);
  if (notYet(withoutAsides(statement.text, index)) && !MUST.test(clause)) return false;
  if (statement.side === "requires") return true;
  return statement.side === "opening" ? STRONG.test(statement.text) : STRICT.test(clause);
}

// ---- Credentials ----

const CREDENTIAL_PATTERNS: Record<Credential, RegExp> = {
  ahpra:
    /\bAHPRA\b|\bNMBA\b|\baustralian health practitioner regulation agency\b|\bregist(?:ered|ration) with (?:the )?(?:nursing and midwifery|medical|psychology|pharmacy|physiotherapy|dental|occupational therapy|paramedicine|podiatry|optometry) board\b|\bregistration as an? (?:registered nurse|enrolled nurse|RN|EN|midwife|medical practitioner|psychologist|pharmacist|physiotherapist|occupational therapist|dentist|paramedic|podiatrist|optometrist|radiographer)\b/i,
  cpa_ca:
    /\bCPA\b(?=\s*(?:\/|,|\bor\b|\band\b|\)|\.|$|qualif|designat|certif|member|program|australia|status|accredit))|\b(?:qualified|certified|member of(?: the)?)\s+CPA\b|\bCA ?ANZ\b|\bchartered accountants?\b(?! australia and new zealand)(?!,? (?:engineers|cpa) australia)|\bCA\s*(?:\/|\bor\b|,)\s*CPA\b|\bACCA\b/i,
  electrical_licence:
    /\b[AB][- ]?grade (?:electrical )?(?:licen[cs]e|electrician)\b|\belectrical (?:worker'?s?\s+|contractor'?s?\s+|trade\s+)?licen[cs]e\b|\blicensed electrician\b|\belectrician'?s? licen[cs]e\b|\bEWL\b/i,
  white_card: /\bwhite card\b|\bconstruction (?:safety )?induction(?: card)?\b|\bgeneral construction induction\b|\bCIC card\b/i,
  driver_licence: /\bdriv(?:er|ers|ing)['’]?s?['’]?\s*licen[cs]e\b|\b(?:car|manual|c[- ]?class|class[- ]c)\s+licen[cs]e\b/i,
  forklift_licence:
    /\bforklift (?:truck )?(?:licen[cs]e|ticket|certificate|high risk)\b|\bL[FO] (?:class )?licen[cs]e\b|\bhigh[- ]risk (?:work )?licen[cs]e \(?LF\b/i,
  rsa: /\bresponsible service of alcohol\b|\b(?:current|valid|hold(?:ing)?|have|with)(?: an?)? (?:nsw |vic |qld |wa |sa |tas )?RSA\b|\bRSA (?:certificate|cert|accreditation|qualification|card|competency)\b|\bRSA\s*(?:\/|and|&)\s*RC?G\b/i,
  teacher_registration:
    /\b(?:VIT|NESA|QCT|TRB|TRBWA|TQI)\b (?:registration|accreditation|registered|accredited)|\bteacher(?:s|'s)? registration\b|\bregist(?:ered|ration) (?:as an? |with the )?teacher\b|\b(?:registration|accreditation) with (?:the )?(?:victorian institute of teaching|NSW education standards authority|queensland college of teachers|teacher(?:s)? registration board)\b/i,
  practising_certificate:
    /\bpractising certificate\b|\badmitt(?:ed|ance) (?:to practi[cs]e |as an? )(?:lawyer|solicitor|legal practitioner|barrister)\b|\badmitted to (?:the )?(?:roll|supreme court)\b/i,
  security_clearance:
    /\b(?:NV-?[12]|negative vetting(?: level [12])?|baseline|positive vetting|PV|TSPV)\b(?:[- ]level)?\s+(?:security\s+)?clearance\b|\b(?:security|defence) clearance\b/i,
  police_check: /\bpolice (?:check|clearance|history check|certificate)\b|\bcriminal (?:history|record) check\b/i,
  wwcc: /\bworking with (?:children|vulnerable people) (?:check|clearance|card|registration)\b|\bWWCC\b|\bWWVP\b|\bblue card\b|\bochre card\b/i,
  ndis_screening: /\bNDIS (?:worker )?(?:screening|check|clearance)\b/i,
};

// "or an equivalent", "or similar": no alternative to what came before.
const EQUIVALENT =
  /\s*(?:\bor\b|\band\/or\b|\/)\s*(?:an?\s+)?(?:equivalent|similar|higher|above|comparable|interstate equivalent|related)\b[\w ]*/gi;
const ALTERNATIVE = /\band\/or\b|\bor\b|(?<=[A-Za-z)]\s?)\/(?=\s?[A-Za-z(])/gi;
const ALTERNATIVE_BOUNDARY = /[,;:()]|\band\b(?!\/)|\bwith\b/i;

// Whether the statement offers the credential as one of several ways in ("trade qualifications or an electrical
// licence", "CA, CPA or a qualified lawyer"), so no one of them is required. Two ways of naming the same credential
// ("CPA or CA", "an electrical licence/restricted electrical licence") are still one requirement.
function isAlternative(text: string, pattern: RegExp): boolean {
  const cleaned = text.replace(EQUIVALENT, "");
  for (const or of cleaned.matchAll(ALTERNATIVE)) {
    const left = cleaned.slice(0, or.index).split(ALTERNATIVE_BOUNDARY).at(-1)!;
    const right = cleaned.slice(or.index + or[0].length).split(ALTERNATIVE_BOUNDARY)[0]!;
    if (pattern.test(left) !== pattern.test(right) && /\w/.test(left) && /\w/.test(right)) return true;
  }
  return false;
}

// Names of the credential that only count as one next to another of its names ("CA or CPA").
const SAME_CREDENTIAL: Partial<Record<Credential, RegExp>> = {
  cpa_ca: /\b(CA|CPA|ACCA|CA ?ANZ|chartered accountants?|certified practising accountants?)\b/i,
};

// "CPA" is also cost per acquisition.
const ACCOUNTING =
  /\b(accountan\w*|accounting|qualifi\w*|qualified|chartered|CA|CAANZ|ACCA|studies|program(me)?|member\w*|designation|certified)\b/i;

// What a statement can say one can get instead: "a clearance is required; applicants must be eligible to obtain one".
const OBTAINED_LATER = new RegExp(
  `(?:${OBTAINABLE.source})[^.;]{0,60}?\\b(one|it|clearances?|licen[cs]es?|registration|card|certificat\\w+|qualifications?)\\b`,
  "i",
);

function requiresCredential(statement: Statement, key: Credential): boolean {
  const pattern = CREDENTIAL_PATTERNS[key];
  const match = pattern.exec(statement.text);
  if (!match || (key === "cpa_ca" && !ACCOUNTING.test(statement.text))) return false;
  if (!CHECKS.has(key) && OBTAINED_LATER.test(statement.text)) return false;
  return requires(statement, match.index, CHECKS.has(key)) && !isAlternative(statement.text, SAME_CREDENTIAL[key] ?? pattern);
}

// ---- Seniority ----

// Tried in order: the first that matches the title gives its level, and null a title that names no level of its own.
const TITLE_LEVELS: [RegExp, Seniority | null][] = [
  [
    /\b(interns?|internships?|vacation (student|program|programme|placement)s?|vacationers?|(summer|winter|seasonal) (intern|student|clerk)s?|clerkships?|cadets?|cadetships?|work experience|(industry |student |clinical |professional )?placements?|work[- ]integrated learning|WIL|co-?ops?)\b/i,
    "intern",
  ],
  [/\bfuneral director\b/i, null],
  [
    /\b(chief [a-z]+ officer|ceo|cfo|cto|coo|cio|ciso|cmo|vice[- ]president|svp|evp|vp|managing director|executive director|group director|general manager|country manager|head of|SES)\b/i,
    "exec",
  ],
  [/\b(art|creative|account|assistant|associate|technical|program|project|clinical) director\b/i, "lead"],
  [/\bdirector\b/i, "exec"],
  [/\blead (generation|gen|qualification)\b/i, null],
  [/\b(assistant (\w+ )?manager|(executive|personal|legal|administrative) assistant)\b/i, null],
  [
    /\b(team lead(er)?|tech(nical)? lead|lead|principal|supervisor|foreman|superintendent|(teacher|nurse|engineer) in charge|(engineering|team|people|nurse unit|unit|group|store|branch|area|regional|site|plant|warehouse|production|workshop|venue|restaurant|centre|center|department|operations|practice|delivery) manager|NUM|EL ?2)\b/i,
    "lead",
  ],
  [
    /\b(senior|snr|sr\.?|leading hand|staff (software |data |machine learning |ml |security |site reliability |platform |backend |frontend |full[- ]?stack )?(engineer|scientist|developer|architect)|EL ?1)\b/i,
    "senior",
  ],
  [
    /\b(graduate (recruit\w*|talent|attraction|acquisition|marketing|campus)|graduate program(me)? (manager|coordinator|lead|officer|specialist|advisor|partner)|(post|under)graduate (certificate|diploma) )/i,
    null,
  ],
  [/\b(graduates?|grads?|new grad|early[- ]careers?)\b/i, "graduate"],
  [
    /\b(junior|jnr|jr\.?|entry[- ]level|trainees?|traineeships?|apprentices?|apprenticeships?|school leavers?|assistant|(level|grade) (1|i)|APS ?[1-3])\b/i,
    "entry",
  ],
  [/\b(intermediate|mid[- ]level|mid[- ]weight|(level|grade) (2|ii)|APS ?[4-6]|experienced)\b/i, "mid"],
  [/\bII\b/, "mid"], // "Engineer II": upper case only, so "ii" in a word list isn't read
];

// A placement or work integrated learning named beside a staff role ("Placement Coordinator", "Advisor Employability
// and Work Integrated Learning (WIL)", "Placement Support Consultant") is a job running the program, not a place in it,
// and an "interim placement" is a recruiter's temporary role: neither makes the title a student's.
const PROGRAM_WORDS = /\b((industry |student |clinical |professional |interim )?placements?|work[- ]integrated learning|WIL)\b/gi;
const PROGRAM_STAFF =
  /\b(advis[eo]rs?|coordinators?|co-ordinators?|officers?|managers?|facilitators?|supervisors?|consultants?|specialists?|support|administrators?|recruiters?|lead|leaders?)\b|\binterim placements?\b/i;

export function titleSeniority(title: string): Seniority | null {
  const read = PROGRAM_STAFF.test(title) ? title.replace(PROGRAM_WORDS, " ") : title;
  for (const [pattern, level] of TITLE_LEVELS) if (pattern.test(read)) return level;
  return null;
}

const MANAGER = /\bmanager\b/i;

// A job's level: its title's, unless its ad states a lower one (years asked go no higher than senior, so they never
// put a lead or executive below their title). A manager whose title names no level of its own (a Marketing Manager,
// an Assistant Store Manager) is the level its ad states, and mid without one.
function seniority(title: string, stated: Seniority | undefined): Seniority | undefined {
  const titled = titleSeniority(title);
  const lower = stated !== undefined && stated !== "senior" && SENIORITIES.indexOf(stated) < SENIORITIES.indexOf(titled ?? "intern");
  if (titled) return lower ? stated : titled;
  if (MANAGER.test(title)) return stated ?? "mid";
  return stated;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUMBER = "\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten";
const YEARS_EXPERIENCE = new RegExp(
  `\\b(${NUMBER})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${NUMBER})\\s*\\+?\\s*)?(?:\\(\\d+\\)\\s*)?(?:years?|yrs?)['’]?\\s*(?:of\\s+)?(?:[\\w&/'’-]+\\s+){0,5}?(?:experience|exp\\b|practice|post[- ](?:qualification|registration|trade|apprenticeship|graduate|grad|admission))`,
  "i",
);
// "2+ years in an IT support or helpdesk role": years in a role, which say experience without the word.
const YEARS_IN_ROLE = new RegExp(
  `\\b(${NUMBER})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${NUMBER})\\s*\\+?\\s*)?(?:years?|yrs?)['’]?\\s+(?:in|as|within)\\s+[^.;:]{0,60}?\\b(?:roles?|positions?|capacity)\\b`,
  "i",
);
// The employer's own years ("our 15 years of experience"), not ones asked for.
const OURS = /\b(our|we have|we've|we bring|boasts?|boasting)\b/i;
const ABOUT_THEM =
  /\b(you|your|candidates?|applicants?|minimum|at least|must|required|essential|need|suit|suited|ideal|ideally|looking for|seeking|someone)\b/i;
const NO_EXPERIENCE = /\bno (?:prior |previous )?experience (?:is )?(?:necessary|required|needed)\b/i;

// The level a title that names none implies: a graduation window's, or the years of experience the ad asks for. Years
// only wished for ("ideally 3+ years", "would suit someone with 3-7 years") still say what level the job is pitched at,
// so unlike a credential they count without a word that makes them a must.
function textSeniority(statements: Statement[], graduation: GraduationWindow | undefined): Seniority | undefined {
  if (graduation) return graduation.penultimate && !graduation.finalYear && !graduation.recentYears ? "intern" : "graduate";
  let years: number | null = null;
  for (const statement of statements) {
    if (statement.side === "involves") continue;
    if (NO_EXPERIENCE.test(statement.text)) return "entry";
    const match = YEARS_EXPERIENCE.exec(statement.text) ?? YEARS_IN_ROLE.exec(statement.text);
    if (!match || OBTAINABLE.test(clauseAt(statement.text, match.index))) continue;
    if (OURS.test(statement.text.slice(Math.max(0, match.index - 40), match.index))) continue;
    if (statement.side === "opening" && !ABOUT_THEM.test(statement.text)) continue;
    const least = NUMBER_WORDS[match[1]!.toLowerCase()] ?? Number(match[1]);
    if (least <= 20) years = Math.max(years ?? 0, least);
  }
  if (years === null) return undefined;
  return years >= 5 ? "senior" : years >= 2 ? "mid" : "entry";
}

// ---- Graduation window ----

const YEAR = "20[1-3]\\d";
const YEAR_RANGE_GRADUATES = new RegExp(`\\b(${YEAR})\\s*(?:\\/|–|-|or|and|&|to)\\s*(${YEAR})\\s+grad(?:uate)?s\\b`, "i");
const YEAR_GRADUATES = new RegExp(`\\b(${YEAR})\\s+grad(?:uate)?s\\b(?!\\s*program)`, "i");
const GRADUATED_IN = new RegExp(
  `\\b(?:graduat(?:ed|ing|e)|complet(?:ed|ing|e)|finish(?:ed|ing))\\b[^.]{0,40}?\\b(?:in|between|from|during|by)\\s+(?:year\\s+)?(${YEAR})(?:\\s*(?:or|and|-|–|to|\\/)\\s*(?:be\\s+(?:graduating|completing)\\s+in\\s+)?(${YEAR}))?`,
  "i",
);
const WITHIN_YEARS = new RegExp(
  `\\b(?:graduated|completed|finished)\\b[^.]{0,60}?\\bwithin (?:the )?(?:last|past)\\s+(${NUMBER})\\s+years?\\b|\\bwithin (${NUMBER}) years? of (?:graduat|completing)`,
  "i",
);
const PENULTIMATE = /(?<!pre-|pre )\bpenultimate\b/i;
const FINAL_YEAR = /\bfinal[- ]year\b(?! apprentice)|\b(?:in|of|completing) (?:your|their) final year\b/i;
const RECENT = /\brecent(?:ly)? (?:graduat\w*|completed)\b/i;
// "Final year, or have completed a degree": any graduate, so no window.
const OR_COMPLETED =
  /\bor (?:have )?(?:completed|finished|graduated)\b(?![^.]{0,60}\b(?:recent|within|last|past)\b)|\b(?:completed|finished) or (?:currently )?(?:in )?(?:your |their )?final\b/i;
const RESTRICTS =
  /\b(must|need to|required?|eligib\w*|to qualify|open to|only|be in|currently|you('re| are)|will be in|have (recently )?(completed|graduated)|graduat(ed|ing) (in|between|from|within))\b/i;
// "Recent graduates" is often only who an ad has in mind ("we're seeking a recent graduate"): it's a window only when
// said to be one.
const ONLY = /\b(must|only|eligib\w*|to apply|restricted to|need to (have|be)|required?)\b/i;
const NOT_FOR_THEM = /^\s*(if|whether) you\b|\b(not be considered|will not|won't|not eligible|ineligible)\b/i;
const SCHOOL = /\b(high school|secondary school|secondary college|year 12|HSC|VCE|ATAR|school leavers?)\b/i;

function graduationWindow(statements: Statement[]): GraduationWindow | undefined {
  const window: GraduationWindow = {};
  const years: number[] = [];
  for (const statement of statements) {
    const { text } = statement;
    if (statement.desirable || NOT_FOR_THEM.test(text) || SOFT.test(text) || SCHOOL.test(text)) continue;
    // "1-2 years in sales or recently graduated": experience is the other way in.
    if (/\bexperience\b/i.test(text) && /\bor\b/i.test(text)) continue;
    if (!RESTRICTS.test(text) && statement.side !== "requires") continue;
    const within = WITHIN_YEARS.exec(text);
    if (within) window.recentYears = Math.max(window.recentYears ?? 0, wordNumber(within[1] ?? within[2]!));
    if (PENULTIMATE.test(text)) window.penultimate = true;
    if (FINAL_YEAR.test(text) && !OR_COMPLETED.test(text)) {
      window.finalYear = true;
      if (RECENT.test(text)) window.recentYears ??= 2;
    }
    if (RECENT.test(text) && ONLY.test(text) && !FINAL_YEAR.test(text)) window.recentYears ??= 2;
    for (const pattern of [YEAR_RANGE_GRADUATES, GRADUATED_IN, YEAR_GRADUATES]) {
      const match = pattern.exec(text);
      if (!match) continue;
      years.push(...[match[1], match[2]].filter((year): year is string => year !== undefined).map(Number));
      break;
    }
  }
  if (years.length > 0) {
    window.from = Math.min(...years);
    window.to = Math.max(...years);
  }
  return Object.keys(window).length > 0 ? window : undefined;
}

function wordNumber(text: string): number {
  return NUMBER_WORDS[text.toLowerCase()] ?? Number(text);
}
