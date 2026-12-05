import { createClient } from "@supabase/supabase-js";
import { config } from "./config";

// Loaded only once someone may be signed in (lib/auth.ts): a visitor's page never downloads it.
export const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
});
