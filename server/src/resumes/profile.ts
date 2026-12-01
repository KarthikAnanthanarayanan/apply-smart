import { z } from "zod";
import { australianStateName } from "../jobs/location/normalise.js";
import { oneLine } from "../ai/prompts/promptText.js";

export const LEVELS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;
const WORK_RIGHTS = ["citizen", "permanent_resident", "visa"] as const;

// Gemini's reading of a resume, saved to resumes.gemini_profile. The user confirms roles, city, state and level.
export const ResumeProfileSchema = z.object({
  summary: z.string(),
  city: z.string().nullable(),
  state: z.string().nullable(), // full name ("New South Wales"), like jobs.state
  level: z.enum(LEVELS),
  years_experience: z.number().min(0).max(60).nullable(),
  suggested_roles: z.array(z.string().min(1)).min(1).max(5),
  skills: z.array(z.string()).max(30),
  experience: z
    .array(
      z.object({
        title: z.string(),
        company: z.string().nullable(),
        start: z.string().nullable(), // as written on the resume, e.g. "Mar 2021"
        end: z.string().nullable(), // null when it's the current role
        highlights: z.array(z.string()).max(4),
      }),
    )
    .max(8),
  education: z.array(z.string()).max(4),
  projects: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        tools: z.array(z.string()),
      }),
    )
    .max(6)
    .default([]),
  work_rights: z.enum(WORK_RIGHTS).nullable().default(null),
});

export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

export const ParsedResumeSchema = ResumeProfileSchema.extend({
  projects: ResumeProfileSchema.shape.projects.unwrap(),
  work_rights: ResumeProfileSchema.shape.work_rights.unwrap(),
});

// What the user confirms on the confirm page, saved to profiles.
export const ConfirmedProfileSchema = z.object(
  {
    wanted_roles: z
      .array(
        z
          .string({ message: "Each wanted role must be text." })
          .transform(toOneLine) // a role is one line of the prompt that classifies it
          .pipe(z.string()
          .trim()
          .min(1, { message: "A wanted role can't be empty." })
          .max(100, {
            message: "A wanted role can be at most 100 characters.",
          })
          .refine(isPrintable, { message: "A wanted role can't contain control characters." })),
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
