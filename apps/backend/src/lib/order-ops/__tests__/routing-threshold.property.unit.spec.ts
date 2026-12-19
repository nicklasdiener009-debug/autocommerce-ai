import fc from "fast-check"
import { routeOrder } from "../routing"

const now = "2026-12-11T12:00:00.000Z"
const maxCost = BigInt(Number.MAX_SAFE_INTEGER)
const thresholds = fc.oneof(
  fc.constantFrom(0, 1, 999_999, 1_000_000),
  fc.integer({ min: 0, max: 1_000_000 })
)

// Keep the first disallowed price representable even at the maximum threshold.
const nearBoundary = thresholds.chain((bp) => {
  const maxApproved = (maxCost * 10_000n) / (10_001n + BigInt(bp))
  return fc
    .oneof(fc.constant(maxApproved), fc.bigInt({ min: 1n, max: maxApproved }))
    .map((approved) => {
      const firstBlocked =
        approved + (approved * BigInt(bp + 1) + 9999n) / 10_000n
      return { approved, bp, costs: [firstBlocked - 1n, firstBlocked] }
    })
})

const arbitraryCosts = fc.record({
  approved: fc.bigInt({ min: 1n, max: maxCost }),
  bp: thresholds,
  costs: fc.tuple(fc.bigInt({ min: 0n, max: maxCost }), fc.constant(maxCost)),
})

it.each([true, false])(
  "compares safe supplier costs at the truncated threshold (allow_split=%s)",
  (allow_split) => {
    fc.assert(
      fc.property(
        fc.oneof(nearBoundary, arbitraryCosts),
        ({ approved, bp, costs }) => {
          for (const cost of costs) {
            // A truncated increase exceeds bp only once it reaches bp + 1.
            // Compare exact products independently of the routing division.
            const allowed =
              (cost - approved) * 10_000n < approved * BigInt(bp + 1)
            const result = routeOrder({
              order_id: "order",
              store_id: "store",
              destination_country: "NL",
              currency: "eur",
              now,
              rules: { max_stock_age_s: 60, allow_split },
              lines: [
                { order_line_id: "line", variant_id: "variant", quantity: 1 },
              ],
              offers: [
                {
                  variant_id: "variant",
                  supplier_id: "supplier",
                  supplier_variant_ref: "ref",
                  supplier_active: true,
                  link_quarantined: false,
                  sellable: "in_stock",
                  stock_observed_at: now,
                  cost_minor: Number(cost),
                  cost_currency: "eur",
                  approved_cost_minor: Number(approved),
                  cost_alert_threshold_bp: bp,
                  ships_to: ["NL"],
                  reliability_bp: null,
                  preferred: false,
                },
              ],
            })
            if (allowed) {
              expect(result).toMatchObject({
                status: "routed",
                groups: [{ lines: [{ expected_cost_minor: Number(cost) }] }],
              })
            } else {
              expect(result).toEqual({
                status: "blocked",
                reasons: [
                  { order_line_id: "line", code: "cost_above_threshold" },
                ],
              })
            }
          }
        }
      ),
      { seed: 903, numRuns: 100 }
    )
  }
)
