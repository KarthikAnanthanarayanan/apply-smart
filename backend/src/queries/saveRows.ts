import { supabase } from "./client.js";

const LINK_BATCH_SIZE = 500;

// Upserts rows in batches. Existing rows are left as they are, unless update is set.
export async function saveRows(
  table: string,
  rows: Record<string, string | number>[],
  onConflict: string,
  update = false,
): Promise<string | null> {
  const failures: string[] = [];
  for (let start = 0; start < rows.length; start += LINK_BATCH_SIZE) {
    const { error } = await supabase
      .from(table)
      .upsert(rows.slice(start, start + LINK_BATCH_SIZE), {
        onConflict,
        ignoreDuplicates: !update,
      });
    if (error) failures.push(error.message);
  }
  return failures.length > 0 ? failures.join("; ") : null;
}
