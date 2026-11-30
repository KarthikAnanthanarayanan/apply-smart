// Every row a paged query returns, 1000 at a time.
export async function allPages<T>(
  build: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from);
    if (error) throw new Error(error.message);
    rows.push(...data!);
    if (data!.length < 1000) break;
  }
  return rows;
}
