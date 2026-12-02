import type { Session } from "@supabase/supabase-js";
import { supabase } from "../../lib/auth";
import { STORAGE_KEYS, writeStored } from "../../lib/storage";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^\d{6,10}$/;
const EMAIL_LIMIT = "We’ve sent too many sign-in emails in the last hour. Use the code from an earlier email, or try again later.";

export function emailProblem(email: string): string | null {
  return EMAIL.test(email) ? null : "Enter your email address.";
}

export async function sendSignInCode(email: string): Promise<string | null> {
  writeStored("local", STORAGE_KEYS.afterSignIn, "1");
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: window.location.origin },
  });
  if (!error) return null;
  writeStored("local", STORAGE_KEYS.afterSignIn, null);
  if (error.code === "over_email_send_rate_limit" || error.status === 429) return EMAIL_LIMIT;
  return error.message;
}

export function codeProblem(code: string): string | null {
  return CODE.test(code) ? null : "Enter the code from the email.";
}

export async function verifySignInCode(email: string, code: string): Promise<{ session: Session } | { error: string }> {
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
  if (error || !data.session) return { error: error?.message ?? "That code didn’t work. Try again." };
  return { session: data.session };
}

export async function startGoogleSignIn(): Promise<string | null> {
  writeStored("local", STORAGE_KEYS.afterSignIn, "1");
  const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin } });
  if (!error) return null;
  writeStored("local", STORAGE_KEYS.afterSignIn, null);
  return error.message;
}
