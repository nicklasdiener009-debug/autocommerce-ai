/**
 * GDPR decision G5 (B124-07): after the fiscal retention period the e-mail
 * address on an order is replaced by ANONYMISED_ORDER_EMAIL. The order, its
 * lines, totals, payments and invoices stay. Runs inside the daily retention
 * job, in batches; the filter skips orders already anonymised, so a repeated
 * or concurrent run changes nothing more (same fixed value). Counts only.
 */

/** Reserved `.invalid` domain (RFC 2606): no mail can ever be sent to it. */
export const ANONYMISED_ORDER_EMAIL = "anonymised@anonymised.invalid"

/** The slice of the Medusa Order module service this step uses. */
export type OrderEmailStore = {
  listAndCountOrders: (
    filters: Record<string, unknown>,
    config: Record<string, unknown>
  ) => Promise<[{ id: string }[], number]>
  updateOrders: (data: { id: string; email: string }[]) => Promise<unknown>
}

const dueFilter = (before: Date) => ({
  created_at: { $lt: before },
  updated_at: { $lt: before },
  email: { $ne: ANONYMISED_ORDER_EMAIL },
})

export async function anonymiseExpiredOrderEmails(
  orders: OrderEmailStore,
  before: Date,
  opts: { dry?: boolean; batch?: number; max_batches?: number } = {}
): Promise<{ anonymised: number }> {
  const batch = Math.min(Math.max(Math.trunc(opts.batch ?? 500), 1), 5000)
  if (opts.dry) {
    const [, n] = await orders.listAndCountOrders(dueFilter(before), {
      select: ["id"],
      take: 1,
    })
    return { anonymised: n }
  }
  let anonymised = 0
  for (let i = 0; i < (opts.max_batches ?? 200); i++) {
    // Always the first page: rows done in this run no longer match.
    const [rows] = await orders.listAndCountOrders(dueFilter(before), {
      select: ["id"],
      take: batch,
      order: { id: "ASC" },
    })
    if (!rows.length) break
    await orders.updateOrders(
      rows.map((r) => ({ id: r.id, email: ANONYMISED_ORDER_EMAIL }))
    )
    anonymised += rows.length
    if (rows.length < batch) break
  }
  return { anonymised }
}
