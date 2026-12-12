export const PAGE_SIZE = 1_000; // Supabase's most rows per request

// Every row a paged query returns. build asks for rows from to to, inclusive; what names the rows in an error.
export async function allPages<T>(
  what: string,
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load ${what}: ${error.message}`);
    rows.push(...data!);
    if (data!.length < PAGE_SIZE) break;
  }
  return rows;
}
