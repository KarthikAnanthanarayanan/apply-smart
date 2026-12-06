import { z } from "zod";
import { oneLine } from "../ai/prompts/promptText.js";

// Entry covers students, interns, graduates and juniors; senior covers leads, managers and executives.
export const LEVELS = ["entry", "mid", "senior"] as const;
export type Level = (typeof LEVELS)[number];

// Levels saved before there were three, as they map now.
const LEGACY_LEVELS: Record<string, Level> = { junior: "entry", lead: "senior", executive: "senior" };

export function readLevel(value: unknown): unknown {
  return typeof value === "string" && value in LEGACY_LEVELS ? LEGACY_LEVELS[value] : value;
}

// The most entries Gemini is asked for. The limit is checked again after empty entries are dropped.
const withMax = <T extends z.ZodArray>(schema: T, max: number) => (Number.isFinite(max) ? schema.meta({ maxItems: max }) : schema);

// Trimmed, with empty entries dropped before any limit is checked.
const textList = (max = Infinity) =>
  withMax(z.array(z.string()), max)
    .transform((items) => items.map((item) => item.trim()).filter(Boolean))
    .refine((items) => items.length <= max, `at most ${max} entries`);
const text = z.string().transform((value) => value.trim());
const optionalText = text.nullable();

// A role with at most this many highlights: Gemini gives each role one dense sentence, two when it holds two distinct
// achievements, however long the resume's account of it, so a parse's output stays about the same size.
const roleSchema = (maxHighlights: number) =>
  z.object({
    title: text,
    company: optionalText,
    start: optionalText, // "YYYY-MM", or "YYYY" when the resume gives only the year
    end: optionalText, // null when it's the current role
    highlights: textList(maxHighlights),
  });
const experienceList = (maxHighlights: number) =>
  withMax(z.array(roleSchema(maxHighlights)), 8)
    // A role with neither a title nor a highlight says nothing, so it's dropped.
    .transform((roles) => roles.filter((role) => role.title || role.highlights.length > 0))
    .refine((roles) => roles.length <= 8, "at most 8 roles");
const projectSchema = z.object({
  name: text,
  description: text,
  tools: textList(),
});
const projectList = withMax(z.array(projectSchema), 6)
  .transform((projects) => projects.filter((project) => project.name || project.description))
  .refine((projects) => projects.length <= 6, "at most 6 projects");

// One qualification, in the parts the profile shows: completed is false while they're still studying for it, and
// graduation_year is then the year they expect to finish.
export const EducationSchema = z.object({
  qualification: text,
  institution: optionalText,
  graduation_year: z.number().int().min(1950).max(2100).nullable(),
  completed: z.boolean(),
});
export type Education = z.infer<typeof EducationSchema>;
const educationList = withMax(z.array(EducationSchema), 4)
  .transform((entries) => entries.filter((entry) => entry.qualification || entry.institution))
  .refine((entries) => entries.length <= 4, "at most 4 education entries");

export const STATES = ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"] as const;
// Where the candidate lives, as their resume says (a city or town and its state, never a street address), and whether
// they want remote work only. Scoring compares it with each job's location.
export const LocationSchema = z.object({
  city: z.string().nullable(),
  state: z.enum(STATES).nullable().catch(null),
  remote_only: z.boolean(),
});
export type Location = z.infer<typeof LocationSchema>;

// Gemini's reading of a resume, as it's asked for it and saved to resumes.gemini_profile. The user confirms its roles,
// level, education, experience and projects. candidate_name is only used to check the summary leaves it out, and isn't
// saved. suggested_roles asks for 3 to 5; fewer is still kept, rather than failing a parse that found fewer.
export const ParsedResumeSchema = z.object({
  summary: z.string(),
  level: z.enum(LEVELS),
  years_experience: z.number().min(0).max(60).nullable(),
  suggested_roles: z.array(z.string().min(1)).min(1).max(5).meta({ minItems: 3, maxItems: 5 }),
  skills: textList(30),
  experience: experienceList(2),
  education: educationList,
  projects: projectList,
  // A parse saved before locations were read has none.
  location: LocationSchema.optional(),
  candidate_name: z.string().nullable(),
});
// What Gemini is asked for: every field, the location included.
export const ParsedResumeRequest = ParsedResumeSchema.extend({ location: LocationSchema });

// A saved parse. Keys it doesn't name are dropped when it loads.
// A parse as stored: one saved before projects has none, one saved with a level from before there were three reads
// as the level it became, and one saved before highlights were cut to two has up to four a role.
export const ResumeProfileSchema = ParsedResumeSchema.omit({ candidate_name: true }).extend({
  level: z.preprocess(readLevel, z.enum(LEVELS)),
  experience: experienceList(4),
  projects: projectList.default([]),
});
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

// What the user confirms on the confirm page: the level and details are saved to profiles, the roles to
// user_role_summaries.
export const ConfirmedProfileSchema = z.object(
  {
    wanted_roles: z
      .array(
        z
          .string({ message: "Each wanted role must be text." })
          .transform(toOneLine) // a role is one line: its chip, and the first line of its summary
          .pipe(
            z
              .string()
              .trim()
              .min(1, { message: "A wanted role can't be empty." })
              .max(100, {
                message: "A wanted role can be at most 100 characters.",
              })
              .refine(isPrintable, { message: "A wanted role can't contain control characters." }),
          ),
        { message: "wanted_roles must be a list of roles." },
      )
      .min(1, { message: "Choose at least 1 wanted role." })
      .max(5, { message: "Choose at most 5 wanted roles." })
      .transform((roles) => [...new Set(roles)]),
    level: z.preprocess(
      readLevel,
      z.enum(LEVELS, {
        message: `level must be one of ${LEVELS.join(", ")}.`,
      }),
    ),
    // What the user confirmed or edited on their profile, in the parse's shapes. Left out, confirming takes them from
    // their newest parsed resume.
    education: optionalList(
      z
        .array(
          z.object({
            qualification: editedText("A qualification", 200),
            institution: editedText("An institution", 200).nullable(),
            graduation_year: z
              .number({ message: "A graduation year must be a number." })
              .int({ message: "A graduation year must be a whole year." })
              .min(1950, { message: "A graduation year must be 1950 or later." })
              .max(2100, { message: "A graduation year must be 2100 or earlier." })
              .nullable(),
            completed: z.boolean({ message: "completed must be true or false." }),
          }),
          { message: "education must be a list of qualifications." },
        )
        .max(8, { message: "Add at most 8 education entries." }),
    ),
    experience: optionalList(
      z
        .array(
          z.object({
            title: editedText("A role's title", 200),
            company: editedText("A role's company", 200).nullable(),
            start: editedText("A role's start", 40).nullable(),
            end: editedText("A role's end", 40).nullable(),
            highlights: z.array(editedText("Each thing you did", 500)).max(10, { message: "Add at most 10 points to a role." }),
          }),
          { message: "experience must be a list of roles." },
        )
        .max(12, { message: "Add at most 12 roles." }),
    ),
    projects: optionalList(
      z
        .array(
          z.object({
            name: editedText("A project's name", 200),
            description: editedText("A project's description", 1000),
            tools: z.array(editedText("Each tool", 100)).max(20, { message: "Add at most 20 tools to a project." }),
          }),
          { message: "projects must be a list of projects." },
        )
        .max(10, { message: "Add at most 10 projects." }),
    ),
  },
  { message: "The body must be a JSON object." },
);

// One line of text the user typed, trimmed, at most max characters.
function editedText(what: string, max: number) {
  return z
    .string({ message: `${what} must be text.` })
    .transform(toOneLine)
    .pipe(
      z
        .string()
        .trim()
        .max(max, { message: `${what} can be at most ${max} characters.` })
        .refine(isPrintable, { message: `${what} can't contain control characters.` }),
    );
}

// A list the body may leave out (a stored profile has null until it's confirmed with one).
function optionalList<T extends z.ZodType>(schema: T) {
  return schema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional();
}

export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;

function toOneLine(text: string): string {
  return oneLine(text).replace(/\t/g, " ");
}

function isPrintable(text: string): boolean {
  return !/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);
}
