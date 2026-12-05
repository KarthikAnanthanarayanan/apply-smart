import { supabase } from "../client.js";

export async function getAuthUser(token: string) {
  return supabase.auth.getUser(token);
}
