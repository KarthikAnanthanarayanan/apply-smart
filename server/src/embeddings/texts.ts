import type { ResumeProfile } from "../services/resume/profile.js";
import { jobDescription } from "../services/resume/jobDescription.js";

const JOB_DESCRIPTION_CHARS = 1_000; // the start of a description says what the job is; the rest is mostly detail
const MAX_SYNONYMS = 30; // ESCO synonyms included as context for a standard title

// gemini-embedding-2 takes the task as a text prefix instead of a task type: searches are embedded as queries and what
// they find as documents, so a query and its best document land close together.

export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

export function documentText(title: string, text: string): string {
  return `title: ${title} | text: ${text}`;
}

// Job titles are the queries that find their standard titles.
export function titleText(title: string): string {
  return queryText(title);
}

export function standardTitleText(name: string, synonyms: string[]): string {
  const others = synonyms.filter((s) => s !== name.toLowerCase()).slice(0, MAX_SYNONYMS);
  return documentText(name, others.length > 0 ? `${name}. Also called: ${others.join(", ")}` : name);
}

export function jobText(job: { title: string; raw_data: unknown }): string {
  const description = jobDescription(job.raw_data, JOB_DESCRIPTION_CHARS);
  return documentText(job.title, description ? `${job.title}\n${description}` : job.title);
}

// A resume searches for the jobs that suit it.
export function resumeText(profile: ResumeProfile): string {
  const roles = profile.experience.map((role) => role.title).filter(Boolean);
  return queryText(
    [
      `Roles wanted: ${profile.suggested_roles.join(", ")}`,
      `Level: ${profile.level}`,
      profile.summary,
      `Skills: ${profile.skills.join(", ")}`,
      roles.length > 0 ? `Experience: ${roles.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

// pgvector reads "[0.1,0.2]"; PostgREST sends it as text.
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}
