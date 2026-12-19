/** Rows per Medusa query.graph page; the default page is smaller, so reads must page. */
export const GRAPH_PAGE = 500
/** Hard stop (pages x size) so a broken source cannot loop forever. */
export const GRAPH_MAX_ROWS = 50_000

/** Reads every row by skip/take until a short page. Throws above GRAPH_MAX_ROWS. */
export async function readAllPages<T>(
  page: (skip: number, take: number) => Promise<T[]>,
  size: number = GRAPH_PAGE
): Promise<T[]> {
  const out: T[] = []
  for (;;) {
    const rows = await page(out.length, size)
    out.push(...rows)
    if (out.length > GRAPH_MAX_ROWS) throw new RangeError("graph scan limit")
    if (rows.length < size) return out
  }
}
