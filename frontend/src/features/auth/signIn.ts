import type { SignInCallback } from "../../lib/auth";

export type Provider = "google" | "azure";

export const CANCELLED = "Sign-in was cancelled. Choose Google or Microsoft to try again.";
export const NEEDS_ADMIN =
  "Your university or workplace has to approve ApplyAhead before that Microsoft account can sign in. Continue with Google, or use a personal Microsoft account.";
export const NO_EMAIL =
  "That account didn’t give us a confirmed email address, which your ApplyAhead account needs. Choose the other option, or use another account.";
export const FAILED = "We couldn’t sign you in. Try again, or choose the other option.";

// What to tell someone back from Google or Microsoft, or null when nothing went wrong.
export function callbackProblem(callback: SignInCallback, signedIn: boolean): string | null {
  if (callback.kind === "none" || signedIn) return null;
  if (callback.kind === "code") return FAILED; // the code couldn't be exchanged, e.g. it was opened in another browser
  // Microsoft's admin consent errors (AADSTS90094, 90095 and 65001) and a user declining (65004) both arrive as
  // access_denied, so the description decides which.
  if (/AADSTS(90094|90095|65001)\b|admin(istrator)?('s)? (approval|consent)/i.test(callback.description)) return NEEDS_ADMIN;
  // Supabase Auth refuses an account whose provider didn't confirm its email address, also as access_denied, and one
  // that came back with no email address at all.
  if (/unverified email|getting user email/i.test(callback.description)) return NO_EMAIL;
  if (callback.error === "access_denied" || /AADSTS65004\b|cancel|declined/i.test(callback.description)) return CANCELLED;
  return FAILED;
}
