import { supabase } from "../../../../database/queries/client.js";

type GetUser = (token: string) => Promise<{
  data: { user: { id: string } | null };
  error: { name: string; status?: number; message: string } | null;
}>;

// The id of the user the token belongs to, or null when the token isn't valid. Throws when Supabase Auth couldn't be
// asked, so an outage is a 500 instead of telling a signed-in user to sign in.
export async function userIdFromToken(
  token: string,
  getUser: GetUser = (t) => supabase.auth.getUser(t),
): Promise<string | null> {
  const { data, error } = await getUser(token);
  if (error && (error.name === "AuthRetryableFetchError" || !error.status || error.status >= 500))
    throw new Error(`Supabase Auth is unavailable: ${error.message}`);
  return error || !data.user ? null : data.user.id;
}
