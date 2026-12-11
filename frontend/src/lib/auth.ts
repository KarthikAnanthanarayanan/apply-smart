import type { SupabaseClient } from "@supabase/supabase-js";
import { config } from "./config";

// What the address said when the page loaded: Google or Microsoft sending someone back with a code, or with an error.
export type SignInCallback = { kind: "none" } | { kind: "code" } | { kind: "error"; error: string; description: string };

// Read before the client starts: it exchanges the code, and the router rewrites the fragment once the app renders.
// Supabase Auth puts a failed sign-in's error in both the query and the fragment; the query wins, as in supabase-js.
const callbackParams = new URLSearchParams(window.location.hash.slice(1));
new URLSearchParams(window.location.search).forEach((value, key) => callbackParams.set(key, value));
const callbackError = callbackParams.get("error") ?? callbackParams.get("error_code") ?? "";
const callbackDescription = callbackParams.get("error_description") ?? "";
export const signInCallback: SignInCallback =
  callbackError || callbackDescription
    ? { kind: "error", error: callbackError, description: callbackDescription }
    : callbackParams.has("code")
      ? { kind: "code" }
      : { kind: "none" };

// supabase-js keeps the session, and the PKCE verifier on the way to Google or Microsoft, under these keys.
export const AUTH_KEY = /^sb-.+-auth-token/;

// The Supabase client is a large download that only someone signing in, or signed in, needs; it's fetched then.
let client: Promise<SupabaseClient> | null = null;
export function loadSupabase(): Promise<SupabaseClient> {
  client ??= import("@supabase/supabase-js").then(({ createClient }) =>
    createClient(config.supabaseUrl, config.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
    }),
  );
  return client;
}

// Whether this device may hold a session: a stored one, or the browser just back from Google or Microsoft.
export function mayBeSignedIn(): boolean {
  if (signInCallback.kind !== "none") return true;
  try {
    for (let i = 0; i < localStorage.length; i++) if (AUTH_KEY.test(localStorage.key(i) ?? "")) return true;
  } catch {
    return false; // storage blocked: no session could have been kept
  }
  return false;
}
