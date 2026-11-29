import type { PgBoss } from "pg-boss";
import { supabase } from "../queries/client.js";
import { classifyWithGemini } from "../services/gemini/classifyTitles.js";
import { ConfirmedProfileSchema } from "../services/resume/profile.js";
import { lookupStandardSynonyms } from "../worker/standardiseTitles.js";
import { SCORE_MATCHES } from "../worker/queues.js";

export type ConfirmResult =
  | { ok: true; unmappedRoles: string[]; errors: string[] }
  | { ok: false; reason: string };

// Saves what the user confirmed, links their roles to standard titles and queues one scoring run for them.
// Roles that no standard title fits are returned so the confirm page can ask for another wording.
export async function confirmProfile(boss: PgBoss, userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((i) => i.message).join("; ") };
  const confirmed = parsed.data;

  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, ...confirmed }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);

  const errors: string[] = [];
  const mapping = await mapRolesToStandardTitles(confirmed.wanted_roles, errors);
  const unmappedRoles = confirmed.wanted_roles.filter((role) => !mapping.has(normaliseTitle(role)));

  if (mapping.size > 0) await queueMatchScoring(boss, userId);
  return { ok: true, unmappedRoles, errors };
}

// role -> standard title ids. Roles title_synonyms doesn't know yet go to Gemini, which saves its answers there,
// so the scoring worker and later users find them with a plain lookup.
export async function mapRolesToStandardTitles(
  roles: string[],
  errors: string[],
): Promise<Map<string, string[]>> {
  const titles = [...new Set(roles.map(normaliseTitle).filter(Boolean))];
  const mapping = await lookupStandardSynonyms(titles);
  const misses = titles.filter((title) => !mapping.has(title));
  if (misses.length > 0) {
    for (const [title, ids] of await classifyWithGemini(misses, errors)) mapping.set(title, ids);
  }
  return mapping;
}

export async function queueMatchScoring(boss: PgBoss, userId: string): Promise<void> {
  await boss.send(SCORE_MATCHES, { userId }, { singletonKey: `user:${userId}` });
}

// title_synonyms.title is stored lower-cased and trimmed.
export function normaliseTitle(title: string): string {
  return title.trim().toLowerCase();
}
