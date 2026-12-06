import { createClient, type Session } from "@supabase/supabase-js";
import type { Page } from "@playwright/test";
import { isLocalUrl } from "../../../src/site/localOnly";
import { frontendEnv, serverEnv } from "./env";

// Sessions for the e2e user, created server-side through the local Supabase's admin API, so the tests never sign in
// through Google, Microsoft or email. Local only: env.ts refuses a non-local URL before Playwright starts, and this
// checks again before the service-role key is used.
const supabaseUrl = serverEnv.SUPABASE_URL ?? "";
function assertLocal(): void {
  if (!isLocalUrl(supabaseUrl) || serverEnv.APP_ENV === "production") {
    throw new Error(`Refusing to create an e2e session against ${supabaseUrl || "an unset SUPABASE_URL"}: local Supabase only.`);
  }
}

assertLocal();
const options = { auth: { autoRefreshToken: false, persistSession: false } };
export const admin = createClient(supabaseUrl, serverEnv.SUPABASE_SERVICE_ROLE_KEY!, options);
const anon = createClient(supabaseUrl, frontendEnv.VITE_SUPABASE_ANON_KEY!, options);

// The admin API mints a one-time token for the user (nothing is sent to them), exchanged straight away for a session.
export async function createSession(email: string): Promise<Session> {
  assertLocal();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw link.error;
  const { data, error } = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: "magiclink" });
  if (error || !data.session) throw error ?? new Error("No session for the e2e user.");
  return data.session;
}

// Signs in through the app's own Google or Microsoft button, with the provider skipped: the browser goes straight
// back to the page with a code, and the code exchange returns a session created for the user here. From there it's
// the app's real handling of a return. Returns the scopes the app asked the provider for.
export async function signInAs(page: Page, email: string, provider: "Google" | "Microsoft"): Promise<string | null> {
  const session = await createSession(email);
  let scopes: string | null = null;
  await page.route("**/auth/v1/authorize**", (route) => {
    const url = new URL(route.request().url());
    scopes = url.searchParams.get("scopes");
    const back = new URL(url.searchParams.get("redirect_to")!);
    back.searchParams.set("code", "e2e");
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await page.route("**/auth/v1/token?grant_type=pkce**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }),
  );
  const exchanged = page.waitForResponse("**/auth/v1/token?grant_type=pkce**");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `Continue with ${provider}` })
    .click();
  await exchanged;
  await page.unroute("**/auth/v1/authorize**");
  await page.unroute("**/auth/v1/token?grant_type=pkce**");
  return scopes;
}
