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

// Saves what the user confirmed, links their roles to standard titles and queues one scoring run for them.
export async function confirmProfile(
  boss: PgBoss,
  userId: string,
  input: unknown,
): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input);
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
    confirmed.wanted_roles,
    errors,
  );
  const unmappedRoles = confirmed.wanted_roles.filter(
    (role) => !mapping.has(normaliseTitle(role)),
  );

  if (mapping.size > 0) await queueMatchScoring(boss, userId);
  return { ok: true, unmappedRoles, errors };
}

// Roles are compared as a set of normalised titles, so reordering or recasing them isn't a change.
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
    for (const [title, ids] of await classifyWithGemini(misses, errors))
      mapping.set(title, ids);
  }
  return mapping;
}

// The user is waiting on these matches, so the run goes ahead of the nightly runs and its Gemini requests ahead of
// nightly work.
async function queueMatchScoring(
  boss: PgBoss,
  userId: string,
): Promise<void> {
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
