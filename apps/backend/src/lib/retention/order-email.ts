/**
 * GDPR decision G5 (B124-07): after the fiscal retention period the e-mail
 * address on an order is replaced by ANONYMISED_ORDER_EMAIL, and (B161-10)
 * its shipping and billing addresses lose every personal field at the same
 * time: name, company, street lines, city, province, postal code, phone and
 * address metadata. Kept, because they are the fiscal record and identify
 * nobody on their own: the order, its lines, totals, tax lines, currency,
 * payments, the address country (VAT place of supply) and the invoices
 * (append-only, see the report of B161-10). Runs inside the daily retention
 * job, in batches. Addresses go first and the e-mail last: the filter skips
 * orders whose e-mail is already anonymised, so an order whose address step
 * failed is picked up again, and a repeated or concurrent run changes
 * nothing more (same fixed values). Counts only.
 */

/** Reserved `.invalid` domain (RFC 2606): no mail can ever be sent to it. */
export const ANONYMISED_ORDER_EMAIL = "anonymised@anonymised.invalid"

/** The slice of the Medusa Order module service this step uses. */
export type OrderEmailStore = {
  listAndCountOrders: (
    filters: Record<string, unknown>,
    config: Record<string, unknown>
  ) => Promise<[OrderRow[], number]>
  updateOrders: (data: { id: string; email: string }[]) => Promise<unknown>
  updateOrderAddresses: (
    data: ({ id: string } & typeof ANONYMISED_ADDRESS)[]
  ) => Promise<unknown>
}

type OrderRow = {
  id: string
  shipping_address_id?: string | null
  billing_address_id?: string | null
}

/**
 * Every personal field of a Medusa order address, cleared. `country_code`
 * (and `customer_id`, an internal key) are deliberately not listed.
 */
export const ANONYMISED_ADDRESS = {
  first_name: null,
  last_name: null,
  company: null,
  address_1: null,
  address_2: null,
  city: null,
  province: null,
  postal_code: null,
  phone: null,
  metadata: null,
} as const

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
      select: ["id", "shipping_address_id", "billing_address_id"],
      take: batch,
      order: { id: "ASC" },
    })
    if (!rows.length) break
    const addressIds = [
      ...new Set(
        rows
          .flatMap((r) => [r.shipping_address_id, r.billing_address_id])
          .filter((a): a is string => !!a)
      ),
    ]
    if (addressIds.length)
      await orders.updateOrderAddresses(
        addressIds.map((id) => ({ id, ...ANONYMISED_ADDRESS }))
      )
    await orders.updateOrders(
      rows.map((r) => ({ id: r.id, email: ANONYMISED_ORDER_EMAIL }))
    )
    anonymised += rows.length
    if (rows.length < batch) break
  }
  return { anonymised }
}
