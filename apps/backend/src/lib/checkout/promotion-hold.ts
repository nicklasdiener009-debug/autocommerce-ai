/**
 * B158-05: a promotion's usage limit holds before payment.
 *
 * Medusa counts a use only when the paid order is created, so the start
 * check against `promotion.used` alone lets every cart that starts checkout
 * before the first one is paid through (limit 2, six parallel carts: six
 * paid discounts). Start therefore also counts the other carts that hold
 * the code in a live checkout: not completed, with a Stripe session that is
 * still payable (pending and not expired) or already paid but not yet
 * completed. Start runs that check and binds its new session under a lock
 * per code, so two starts can never both take the last use.
 *
 * Scope: the promotion's own `limit`. Campaign budgets keep the start check
 * on their counters plus the paid-overrun backstop of decision F1
 * (promotion-overrun.ts), which also covers a session that expires while
 * its payment is in flight.
 */

/** Lock key for one promotion code during checkout start. */
export function promotionHoldKey(code: string): string {
  return `ac-promo-hold:${code}`
}

/** The distinct codes of a cart's adjustments, sorted (stable lock order). */
export function promotionCodes(actions: { code?: string | null }[]): string[] {
  return [
    ...new Set(actions.map((a) => a?.code).filter((c): c is string => !!c)),
  ].sort()
}

type Pg = { raw(sql: string, bindings?: unknown[]): Promise<unknown> }

/**
 * Raw SQL over Medusa 2.23 core tables (cart, its adjustments, the
 * cart-payment-collection link and payment_session): one read
 * instead of a cart scan through Query. The checkout-races HTTP spec runs it
 * against the real schema.
 */
const inFlightSql = (n: number) => {
  const list = Array(n).fill("?").join(", ")
  return `
SELECT a.code, COUNT(DISTINCT c.id)::int AS n
FROM (
  SELECT li.cart_id, adj.code
    FROM cart_line_item_adjustment adj
    JOIN cart_line_item li ON li.id = adj.item_id AND li.deleted_at IS NULL
   WHERE adj.deleted_at IS NULL AND adj.code IN (${list})
  UNION
  SELECT sm.cart_id, adj.code
    FROM cart_shipping_method_adjustment adj
    JOIN cart_shipping_method sm
      ON sm.id = adj.shipping_method_id AND sm.deleted_at IS NULL
   WHERE adj.deleted_at IS NULL AND adj.code IN (${list})
) a
JOIN cart c ON c.id = a.cart_id
  AND c.id <> ? AND c.completed_at IS NULL AND c.deleted_at IS NULL
JOIN cart_payment_collection cpc
  ON cpc.cart_id = c.id AND cpc.deleted_at IS NULL
JOIN payment_session ps
  ON ps.payment_collection_id = cpc.payment_collection_id
  AND ps.deleted_at IS NULL
WHERE ps.status IN ('authorized', 'captured')
   OR (ps.status IN ('pending', 'requires_more')
       AND (ps.data->>'expires_at') ~ '^[0-9]+$'
       AND (ps.data->>'expires_at')::bigint > ?)
GROUP BY a.code`
}

/**
 * Per code: how many OTHER carts hold it in a live checkout (see above).
 * `nowSeconds` is Unix time; sessions without a numeric `expires_at` are
 * not counted while pending (Stripe Checkout always sets one here).
 */
export async function promotionsInFlight(
  pg: Pg,
  codes: string[],
  exceptCartId: string,
  nowSeconds: number
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!codes.length) return out
  const res = (await pg.raw(inFlightSql(codes.length), [
    ...codes,
    ...codes,
    exceptCartId,
    nowSeconds,
  ])) as { rows?: { code: string; n: number | string }[] }
  for (const r of res.rows ?? []) out.set(r.code, Number(r.n))
  return out
}
