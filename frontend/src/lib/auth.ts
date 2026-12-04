import { createClient } from "@supabase/supabase-js";
import { config } from "./config";

// What the address said when the page loaded: Google or Microsoft sending someone back with a code, or with an error.
export type SignInCallback = { kind: "none" } | { kind: "code" } | { kind: "error"; error: string; description: string };

// Supabase Auth puts a failed sign-in's error in both the query and the fragment; the query wins, as in supabase-js.
export function readCallback(href: string): SignInCallback {
  const url = new URL(href);
  const params = new URLSearchParams(url.hash.slice(1));
  url.searchParams.forEach((value, key) => params.set(key, value));
  const error = params.get("error") ?? params.get("error_code") ?? "";
  const description = params.get("error_description") ?? "";
  if (error || description) return { kind: "error", error, description };
  return params.has("code") ? { kind: "code" } : { kind: "none" };
}

// Read before the client starts: it exchanges the code, and the router rewrites the fragment once the app renders.
export const signInCallback = readCallback(window.location.href);

export const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
});
