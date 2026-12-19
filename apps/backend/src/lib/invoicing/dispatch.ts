/**
 * Dispatch country per invoicing document (B170-05, shared by the OSS
 * threshold job and the accountant export since B178-02). Read-only on
 * supplier orders. Rule: docs/operations/vat-oss.md "Dispatch country".
 */

/**
 * Dispatch country per supplier id from SUPPLIER_DISPATCH_COUNTRIES
 * ("sup_a=DE,sup_b=NL"; ISO alpha-2). A supplier not listed is unknown.
 */
export function supplierDispatchCountries(
  raw: string | undefined = process.env.SUPPLIER_DISPATCH_COUNTRIES
): Map<string, string> {
  const m = new Map<string, string>()
  for (const part of (raw ?? "").split(",")) {
    const [id, c] = part.split("=").map((x) => x.trim())
    if (id && /^[A-Za-z]{2}$/.test(c ?? "")) m.set(id, c.toUpperCase())
  }
  return m
}

export type TraceReader = {
  getTrace(order_id: string, store_id: string): Promise<any>
}

/** order_line_id -> dispatch country (null unknown); undefined = no supplier order (own stock). */
export async function dispatchByLine(
  svc: TraceReader,
  order_id: string,
  store_id: string,
  countries: Map<string, string>
): Promise<Map<string, string | null> | undefined> {
  let trace: any
  try {
    trace = await svc.getTrace(order_id, store_id)
  } catch (e) {
    if ((e as { status?: number })?.status === 404) return undefined
    throw e
  }
  const out = new Map<string, string | null>()
  for (const so of trace.supplier_orders ?? []) {
    if (so.status === "cancelled") continue
    for (const it of so.items ?? [])
      out.set(
        String(it.order_line_id),
        countries.get(String(so.supplier_id)) ?? null
      )
  }
  return out
}

type DocLike = {
  series: "invoice" | "credit_note"
  order_id?: string
  document: { lines?: { kind?: string; order_line_id?: string }[] }
  dispatch_countries?: (string | null)[]
}

/**
 * Adds `dispatch_countries` (one per item line; a credit note takes every
 * dispatch country of its order) to the documents of one store. Documents
 * without a supplier order stay as they are (own stock). One trace read per
 * order.
 */
export async function withDispatchCountries<T extends DocLike>(
  docs: readonly T[],
  store_id: string,
  svc: TraceReader,
  countries: Map<string, string>
): Promise<(T & { dispatch_countries?: (string | null)[] })[]> {
  const byOrder = new Map<string, Map<string, string | null> | undefined>()
  const out: (T & { dispatch_countries?: (string | null)[] })[] = []
  for (const d of docs) {
    const items = (d.document.lines ?? []).filter((l) => l.kind === "item")
    const credit = d.series === "credit_note"
    if (!d.order_id || (!items.length && !credit)) {
      out.push(d)
      continue
    }
    if (!byOrder.has(d.order_id))
      byOrder.set(
        d.order_id,
        await dispatchByLine(svc, d.order_id, store_id, countries)
      )
    const map = byOrder.get(d.order_id)
    out.push(
      map
        ? {
            ...d,
            dispatch_countries: credit
              ? [...new Set(map.values())]
              : items.map((l) => map.get(l.order_line_id ?? "") ?? null),
          }
        : d
    )
  }
  return out
}
