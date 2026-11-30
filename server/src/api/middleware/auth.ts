import { getAuthUser } from "../../../../database/queries/account.js";

type GetUser = (token: string) => Promise<{
  data: { user: { id: string } | null };
  error: { name: string; status?: number; message: string } | null;
}>;

// See if its valid token and get user
export async function userIdFromToken(
  token: string,
  getUser: GetUser = getAuthUser, // default auth
): Promise<string | null> {
  const { data, error } = await getUser(token);
  if (
    error &&
    (error.name === "AuthRetryableFetchError" ||
      !error.status ||
      error.status >= 500)
  )
    throw new Error(`Supabase Auth is unavailable: ${error.message}`);
  return error || !data.user ? null : data.user.id;
}
