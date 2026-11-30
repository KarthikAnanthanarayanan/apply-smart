import type { PgBoss } from "pg-boss";
import { supabase } from "../../../database/queries/client.js";
import { classifyWithGemini } from "../services/gemini/classifyTitles.js";
import {
  ConfirmedProfileSchema,
  type ConfirmedProfile,
} from "../services/resume/profile.js";
import { lookupStandardSynonyms } from "../../../database/queries/titleSynonyms.js";
import { ON_DEMAND_PRIORITY, SCORE_MATCHES } from "../worker/queues.js";

export type ConfirmResult =
  | { ok: true; unmappedRoles: string[]; errors: string[] }
  | { ok: false; reason: string };

type MatchedFields = Pick<ConfirmedProfile, "wanted_roles" | "state" | "level">;

// Saves what the user confirmed and link their customTitles to standardTitles and queues 1 message in SCORE_MATCHES per userId
export async function confirmProfile(
  boss: PgBoss,
  userId: string,
  input: unknown,
): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // checks user input (mostly Gemini suggestions + their edits)
  if (!parsed.success)
    return {
      ok: false,
      reason: parsed.error.issues.map((i) => i.message).join("; "),
    };
  const confirmed = parsed.data;

  const { data: previous, error: loadError } = await supabase
    .from("profiles")
    .select("wanted_roles, state, level")
    .eq("id", userId)
    .maybeSingle();
  if (loadError)
    throw new Error(`Could not load profile: ${loadError.message}`);

  const { error } = await supabase
    .from("profiles")
    .upsert({ id: userId, ...confirmed }, { onConflict: "id" });
  if (error) throw new Error(`Could not save profile: ${error.message}`);

  // If profile was already created and now being edited, delete all previous matches so we can replace with new ones!
  if (previous && matchedFieldsChanged(previous as MatchedFields, confirmed)) {
    const { error: deleteError } = await supabase
      .from("job_matches")
      .delete()
      .eq("user_id", userId)
      .is("status", null);
    if (deleteError)
      throw new Error(`Could not clear old matches: ${deleteError.message}`);
  }

  const errors: string[] = [];
  const mapping = await mapRolesToStandardTitles(
    // customTitle: [standardTitleId1, standardTitleId2...] AND is saved to synoyms mapped to userId for queue to look up jobs
    confirmed.wanted_roles,
    errors,
  );
  const unmappedRoles = confirmed.wanted_roles.filter(
    (role) => !mapping.has(normaliseTitle(role)),
  );

  if (mapping.size > 0) await queueMatchScoring(boss, userId);
  return { ok: true, unmappedRoles, errors };
}

// See if previous roles were edited, only then do you delete them as they become redundant!
export function matchedFieldsChanged(
  previous: MatchedFields,
  next: MatchedFields,
): boolean {
  const roles = (r: string[] | null) =>
    [...new Set((r ?? []).map(normaliseTitle))].sort().join("\n");
  return (
    roles(previous.wanted_roles) !== roles(next.wanted_roles) ||
    previous.state !== next.state ||
    previous.level !== next.level
  );
}

// role -> standard title ids WITH lookup then gemini attribution
export async function mapRolesToStandardTitles(
  roles: string[],
  errors: string[],
): Promise<Map<string, string[]>> {
  const titles = [...new Set(roles.map(normaliseTitle).filter(Boolean))];
  const mapping = await lookupStandardSynonyms(titles);
  const misses = titles.filter((title) => !mapping.has(title));
  if (misses.length > 0) {
    for (const [title, ids] of await classifyWithGemini(misses, errors))
      mapping.set(title, ids);
  }
  return mapping;
}

// Puts 1 message per user in the queue and has greater priorty over scheduled runs!
async function queueMatchScoring(boss: PgBoss, userId: string): Promise<void> {
  await boss.send(
    SCORE_MATCHES,
    { userId },
    { singletonKey: scoringKey(userId), priority: ON_DEMAND_PRIORITY },
  );
}

export function scoringKey(userId: string): string {
  return `user:${userId}`;
}

// title_synonyms.title is stored lower-cased and trimmed.
function normaliseTitle(title: string): string {
  return title.trim().toLowerCase();
}
