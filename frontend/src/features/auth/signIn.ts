import { loadSupabase, type SignInCallback } from "../../lib/auth";

export type Provider = "google" | "azure";

const CALLBACK_PARAMS = ["code", "error", "error_code", "error_description", "error_uri", "sb"];

export const CANCELLED = "Sign-in was cancelled. Choose Google or Microsoft to try again.";
export const NEEDS_ADMIN =
  "Your university or workplace has to approve Apply Smart before that Microsoft account can sign in. Continue with Google, or use a personal Microsoft account.";
export const NO_EMAIL =
  "That account didn’t give us a confirmed email address, which your Apply Smart account needs. Choose the other option, or use another account.";
export const FAILED = "We couldn’t sign you in. Try again, or choose the other option.";

// Microsoft's admin consent errors (AADSTS90094, 90095 and 65001) and a user declining (65004) both arrive as
// access_denied, so the description decides which.
const ADMIN_CONSENT = /AADSTS(90094|90095|65001)\b|admin(istrator)?('s)? (approval|consent)/i;
const DECLINED = /AADSTS65004\b|cancel|declined/i;
// Supabase Auth refuses an account whose provider didn't confirm its email address, also as access_denied, and one
// that came back with no email address at all.
const EMAIL_PROBLEM = /unverified email|getting user email/i;

// What to tell someone back from Google or Microsoft, or null when nothing went wrong.
export function callbackProblem(callback: SignInCallback, signedIn: boolean): string | null {
  if (callback.kind === "none" || signedIn) return null;
  if (callback.kind === "code") return FAILED; // the code couldn't be exchanged, e.g. it was opened in another browser
  if (ADMIN_CONSENT.test(callback.description)) return NEEDS_ADMIN;
  if (EMAIL_PROBLEM.test(callback.description)) return NO_EMAIL;
  if (callback.error === "access_denied" || DECLINED.test(callback.description)) return CANCELLED;
  return FAILED;
}

// Takes the code or error off the address, so a reload or a shared link doesn't repeat it.
export function tidyAddress(): void {
  const url = new URL(window.location.href);
  const before = url.search;
  for (const key of CALLBACK_PARAMS) url.searchParams.delete(key);
  if (url.search === before) return;
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

// Leaves for Google or Microsoft, which send the browser back to this page. Returns an error message if it can't.
export async function startSignIn(provider: Provider): Promise<string | null> {
  const { origin, pathname, hash } = window.location;
  const supabase = await loadSupabase();
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${origin}${pathname}${hash}`,
      // Microsoft leaves the email address and name out of its token unless asked; every account needs an email address.
      ...(provider === "azure" ? { scopes: "email profile" } : {}),
    },
  });
  return error ? FAILED : null;
}
