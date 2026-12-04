import { createHash } from "node:crypto";
import { documentText } from "../../ai/embeddings/texts.js";
import { isRecord } from "../boards/shared/http.js";
import { scoringDescription } from "./adSections.js";
import { jobFacts } from "./jobFacts.js";

// The most characters of a job's ad its content embedding is made from, title included.
const CONTENT_CHARS = 2_000;

// The text a job's content embedding is made from: its title with what the job involves and requires, boilerplate left
// out. A role a GitHub list names without an ad has its key skills instead. Null when there's neither.
export function contentText(title: string, raw: unknown): string | null {
  const body = listedSkills(raw) ?? scoringDescription(raw, Math.max(CONTENT_CHARS - title.length, 0));
  return body.trim() ? documentText(title, body) : null;
}

function listedSkills(raw: unknown): string | null {
  if (!isRecord(raw) || raw.source !== "list_role") return null;
  const skills = Array.isArray(raw.key_skills) ? raw.key_skills.filter((skill): skill is string => typeof skill === "string") : [];
  return skills.length > 0 ? `Key skills: ${skills.join(", ")}` : "";
}

export function contentKey(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// The job's board data with what's read from it as it's saved: its facts, and the key of its content when it has any.
// Jobs with the same key share one content embedding.
export function withReadFacts(title: string, raw: Record<string, unknown>): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ...board } = raw;
  const text = contentText(title, board);
  return { ...board, facts: jobFacts(title, board), ...(text ? { content_key: contentKey(text) } : {}) };
}
