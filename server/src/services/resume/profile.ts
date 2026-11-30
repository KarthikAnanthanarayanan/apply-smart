import { z } from "zod";
import { australianStateName } from "../ats/shared/normalise.js";

export const LEVELS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// Gemini's reading of a resume, saved to resumes.gemini_profile. The user confirms roles, city, state and level.
export const ResumeProfileSchema = z.object({
  full_name: z.string().nullable(),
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
});

export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

// What the user confirms on the confirm page, saved to profiles.
export const ConfirmedProfileSchema = z.object({
  wanted_roles: z
    .array(z.string().trim().min(1).max(100))
    .min(1)
    .max(5)
    .transform((roles) => [...new Set(roles)]),
  city: z.string().trim().min(1).nullable(),
  state: z
    .string()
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
  level: z.enum(LEVELS),
});

export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;
