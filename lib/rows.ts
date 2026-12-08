/**
 * Every row a query matches. PostgREST returns at most 1,000 rows a request
 * (Supabase's max-rows), and there are more cities than that, so a plain
 * select silently drops the rest. [page] builds the query for one range.
 */
export async function allRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  size = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 100_000; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < size) break;
  }
  return out;
}
