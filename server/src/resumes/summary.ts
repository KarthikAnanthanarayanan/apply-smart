const PRONOUNS = /\b(he|she|him|his|her|hers|himself|herself)\b/i;

// Whether a summary names the candidate or calls them he or she. Each part of the name counts on its own, matched as
// written (capitalised), so "Will" the name doesn't match "will" the word.
export function summaryNamesCandidate(summary: string, candidateName: string | null): boolean {
  if (PRONOUNS.test(summary)) return true;
  const parts = (candidateName ?? "").split(/[\s,.()]+/).filter((part) => part.length >= 2);
  return parts.some((part) => new RegExp(`(^|[^\\p{L}])${escapeRegExp(part)}($|[^\\p{L}])`, "u").test(summary));
}

// The summary's sentences that don't name the candidate, for when Gemini's retry still names them.
export function withoutCandidate(summary: string, candidateName: string | null): string {
  return summary
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !summaryNamesCandidate(sentence, candidateName))
    .join(" ");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
