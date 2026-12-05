import { supabase } from "../client.js";

const BUCKET = "logos";
// A logo's path names its content, so a new logo gets a new path and a browser may keep one for a year untouched.
// supabase-js sends this as "max-age=<it>".
const CACHE_CONTROL = "31536000, immutable";

export interface LogoCompany {
  company_id: string;
  name: string;
  company_board_id: string;
  hosts: string[];
  logo_path: string | null;
  logo_fetched_at: string | null;
}

export async function loadLogoCompanies(): Promise<LogoCompany[]> {
  const { data, error } = await supabase.rpc("logo_companies");
  if (error) throw new Error(`Could not load companies for logos: ${error.message}`);
  return data as LogoCompany[];
}

export interface SavedLogo {
  companyId: string;
  path: string;
  source: string;
  width: number;
  webp: Buffer;
}

// Uploads the logo, points the company's row at it, then removes the logo it replaces.
export async function saveLogo(logo: SavedLogo, previousPath: string | null): Promise<void> {
  if (logo.path !== previousPath) {
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(logo.path, logo.webp, { contentType: "image/webp", cacheControl: CACHE_CONTROL, upsert: true });
    if (error) throw new Error(`Could not upload logo ${logo.path}: ${error.message}`);
  }
  const { error } = await supabase.from("logos").upsert({
    company_id: logo.companyId,
    path: logo.path,
    source: logo.source.slice(0, 500),
    width: logo.width,
    fetched_at: new Date().toISOString(),
  });
  if (error) throw new Error(`Could not save logo for company ${logo.companyId}: ${error.message}`);
  if (previousPath && previousPath !== logo.path) {
    const { error: removeError } = await supabase.storage.from(BUCKET).remove([previousPath]);
    if (removeError) console.error(`Could not remove old logo ${previousPath}: ${removeError.message}`);
  }
}

// Every object in the bucket with its size, for the logo report.
export async function logoStorageBytes(): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(BUCKET).list("", { limit: 1000, offset });
    if (error) throw new Error(`Could not list logos: ${error.message}`);
    for (const file of data) {
      files++;
      bytes += Number((file.metadata as { size?: number } | null)?.size ?? 0);
    }
    if (data.length < 1000) return { files, bytes };
  }
}
