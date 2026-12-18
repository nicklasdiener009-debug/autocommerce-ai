import {
  DEFAULT_RECONCILE_SETTLE_MS,
  MIN_RECONCILE_SETTLE_MS,
  COMMITTED_REFUND_STATUSES,
  PENDING_REFUND_STATUSES,
  settleMsFromEnv,
} from "../refunds"
import { orderTotals } from "../../finance"

/** B139-03: kills surviving mutants of post-purchase/refunds.ts and finance/totals.ts. */
describe("refund settle window", () => {
  it("default is exactly 15 minutes", () => {
    expect(DEFAULT_RECONCILE_SETTLE_MS).toBe(900_000)
  })
  it("accepts exactly 7 days and rejects values just outside the production window", () => {
    const week = 7 * 86_400_000
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: String(week) })).toBe(
      week
    )
    expect(
      settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: String(week + 1) })
    ).toBe(DEFAULT_RECONCILE_SETTLE_MS)
    expect(
      settleMsFromEnv({
        NODE_ENV: "production",
        REFUND_RECONCILE_SETTLE_MS: String(MIN_RECONCILE_SETTLE_MS - 1),
      })
    ).toBe(DEFAULT_RECONCILE_SETTLE_MS)
    expect(settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: undefined })).toBe(
      DEFAULT_RECONCILE_SETTLE_MS
    )
    expect(
      settleMsFromEnv({ REFUND_RECONCILE_SETTLE_MS: "1.5", NODE_ENV: "test" })
    ).toBe(DEFAULT_RECONCILE_SETTLE_MS)
  })
})

describe("refund status sets", () => {
  it("committed and pending statuses keep failed (money may still be at the provider)", () => {
    for (const s of [
      "requested",
      "awaiting_approval",
      "approved",
      "submitted",
      "failed",
    ]) {
      expect(COMMITTED_REFUND_STATUSES).toContain(s)
      expect(PENDING_REFUND_STATUSES).toContain(s)
    }
    expect(COMMITTED_REFUND_STATUSES).toContain("succeeded")
    expect(PENDING_REFUND_STATUSES).not.toContain("succeeded")
    expect(PENDING_REFUND_STATUSES).not.toContain("cancelled")
    expect(COMMITTED_REFUND_STATUSES).not.toContain("cancelled")
  })
})

describe("orderTotals ordering", () => {
  const T = new Date("2026-12-01T10:00:00.000Z")
  let n = 0
  const e = (
    order_id: string | null,
    currency: string
  ): Parameters<typeof orderTotals>[0][number] => ({
    id: `fent_${++n}`,
    store_id: "sc_a",
    order_id,
    supplier_order_id: null,
    refund_request_id: null,
    kind: "supplier_cost",
    amount_minor: -100,
    currency,
    status: "confirmed",
    source: "simulation",
    source_ref: `r${n}`,
    idempotency_key: `k${n}`,
    corrects_entry_id: null,
    occurred_at: T,
    recorded_at: T,
    recorded_by: "u",
  })
  it("sorts by order id with null first, then by currency", () => {
    const out = orderTotals([
      e("b", "usd"),
      e("a", "usd"),
      e(null, "eur"),
      e("a", "eur"),
      e("b", "eur"),
    ])
    expect(out.map((t) => [t.order_id, t.currency])).toEqual([
      [null, "eur"],
      ["a", "eur"],
      ["a", "usd"],
      ["b", "eur"],
      ["b", "usd"],
    ])
  })
})
