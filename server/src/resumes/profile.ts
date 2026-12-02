import { z } from "zod";
import { australianStateName } from "../jobs/location/normalise.js";
import { oneLine } from "../ai/prompts/promptText.js";

export const LEVELS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// The most entries Gemini is asked for. The limit is checked again after empty entries are dropped.
const withMax = <T extends z.ZodArray>(schema: T, max: number) => (Number.isFinite(max) ? schema.meta({ maxItems: max }) : schema);

// Trimmed, with empty entries dropped before any limit is checked.
const textList = (max = Infinity) =>
  withMax(z.array(z.string()), max)
    .transform((items) => items.map((item) => item.trim()).filter(Boolean))
    .refine((items) => items.length <= max, `at most ${max} entries`);
const text = z.string().transform((value) => value.trim());
const optionalText = text.nullable();

const roleSchema = z.object({
  title: text,
  company: optionalText,
  start: optionalText, // as written on the resume, e.g. "Mar 2021"
  end: optionalText, // null when it's the current role
  highlights: textList(4),
});
const projectSchema = z.object({
  name: text,
  description: text,
  tools: textList(),
});
const projectList = withMax(z.array(projectSchema), 6)
  .transform((projects) => projects.filter((project) => project.name || project.description))
  .refine((projects) => projects.length <= 6, "at most 6 projects");

// Gemini's reading of a resume, saved to resumes.gemini_profile. The user confirms roles, city, state and level.
// Keys it doesn't name, such as work_rights in older profiles, are dropped when it loads.
export const ResumeProfileSchema = z.object({
  summary: z.string(),
  city: z.string().nullable(),
  state: z.string().nullable(), // full name ("New South Wales"), like jobs.state
  level: z.enum(LEVELS),
  years_experience: z.number().min(0).max(60).nullable(),
  suggested_roles: z.array(z.string().min(1)).min(1).max(5),
  skills: textList(30),
  experience: withMax(z.array(roleSchema), 8)
    // A role with neither a title nor a highlight says nothing, so it's dropped.
    .transform((roles) => roles.filter((role) => role.title || role.highlights.length > 0))
    .refine((roles) => roles.length <= 8, "at most 8 roles"),
  education: textList(4),
  projects: projectList.default([]),
});

export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

// Gemini's answer. candidate_name is only used to check the summary leaves it out, and isn't saved.
export const ParsedResumeSchema = ResumeProfileSchema.extend({
  projects: projectList,
  candidate_name: z.string().nullable(),
});

// What the user confirms on the confirm page, saved to profiles.
export const ConfirmedProfileSchema = z.object(
  {
    wanted_roles: z
      .array(
        z
          .string({ message: "Each wanted role must be text." })
          .transform(toOneLine) // a role is one line of the prompt that classifies it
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
    city: z
      .string({ message: "city must be text or null." })
      .transform(toOneLine)
      .pipe(
        z
          .string()
          .trim()
          .min(1, { message: "city can't be empty; use null for none." })
          .max(100, { message: "city can be at most 100 characters." })
          .refine(isPrintable, { message: "city can't contain control characters." }),
      )
      .nullable(),
    state: z
      .string({ message: "state must be text." })
      .trim()
      .transform((value, ctx) => {
        const name = australianStateName(value);
        if (name) return name;
        ctx.addIssue({
          code: "custom",
          message: `"${value}" isn't an Australian state or territory. Use a name or code, such as "New South Wales" or "NSW".`,
        });
        return z.NEVER;
      }),
    level: z.enum(LEVELS, {
      message: `level must be one of ${LEVELS.join(", ")}.`,
    }),
  },
  { message: "The body must be a JSON object." },
);

export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;

function toOneLine(text: string): string {
  return oneLine(text).replace(/\t/g, " ");
}

function isPrintable(text: string): boolean {
  return !/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);
}
