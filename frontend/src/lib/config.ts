const env = import.meta.env;

if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
  throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in project/config/env/frontend/.env.local");
}

export const config = {
  apiBase: `${env.VITE_API_URL ?? ""}/api/v1`,
  supabaseUrl: env.VITE_SUPABASE_URL,
  supabaseKey: env.VITE_SUPABASE_ANON_KEY,
};
