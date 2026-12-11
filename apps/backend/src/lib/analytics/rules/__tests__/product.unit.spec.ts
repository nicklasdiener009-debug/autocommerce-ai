import { NOT_INCLUDED } from "../../../validation/commercial"
import type { OrderLineInput, OrderLineResult } from "../../types"
import { isSettled, orderLineContribution, productMeasurement } from ".."
import { costs, DONE, line, NO_REFUND } from "./fixtures"

const NOW = new Date("2026-12-11T12:00:00.000Z")
const SETTLED = "2026-11-01T10:00:00.000Z" // 40 days before NOW
const FRESH = "2026-12-01T10:00:00.000Z" // 10 days before NOW

/** n single-line orders of one product, each complete and positive. */
function orders(n: number, captured_at = SETTLED) {
  const lines: OrderLineInput[] = Array.from({ length: n }, (_, i) =>
    line({ order_id: `order_${i}`, line_id: `line_${i}`, captured_at })
  )
  const results = lines.map((l) =>
    orderLineContribution(l, costs(), "63", NO_REFUND, DONE)
  )
  return { lines, results }
}

describe("productMeasurement", () => {
  it("shows counts only below 30 settled orders", () => {
    const { lines, results } = orders(29)
    const m = productMeasurement(lines, results, NOW)
    expect(m.verdict).toBe("not_enough_data")
    expect(m.settled_orders_range).toBeNull()
    expect(m.paid_orders).toBe(29)
    expect(m.settled_orders).toBe(29)
    expect(m.units).toBe(29)
    expect(m.revenue).toBe(String(29 * 2499))
    expect(m.contribution_total).toBe(String(29 * 807))
  })

  it("says review and shows the range from 30 settled orders", () => {
    const { lines, results } = orders(30)
    const m = productMeasurement(lines, results, NOW)
    expect(m.verdict).toBe("review")
    expect(m.settled_orders_range).not.toBeNull()
    expect(m.settled_orders_range?.low).toBeCloseTo(20.24, 1)
    expect(m.settled_orders_range?.high).toBeCloseTo(42.83, 1)
    expect(m).toMatchObject({
      product_id: "prod_1",
      store_id: "sc_1",
      market: "nl",
      complete_lines: 30,
      total_lines: 30,
      label: "estimated",
      reasons: [],
      not_included: NOT_INCLUDED,
      test_data: true,
    })
  })

  it("does not count unsettled orders towards the 30 and labels them delayed", () => {
    const a = orders(29)
    const b = orders(5, FRESH)
    const fresh_lines = b.lines.map((l, i) => ({
      ...l,
      order_id: `fresh_${i}`,
      line_id: `fresh_line_${i}`,
    }))
    const fresh_results = b.results.map((r, i) => ({
      ...r,
      line_id: `fresh_line_${i}`,
    }))
    const m = productMeasurement(
      [...a.lines, ...fresh_lines],
      [...a.results, ...fresh_results],
      NOW
    )
    expect(m.paid_orders).toBe(34)
    expect(m.settled_orders).toBe(29)
    expect(m.verdict).toBe("not_enough_data")
    expect(m.label).toBe("delayed")
  })

  it("counts an order as settled exactly settle_days after capture", () => {
    const at = new Date(NOW.getTime() - 30 * 86400000).toISOString()
    const just = new Date(NOW.getTime() - 30 * 86400000 + 1).toISOString()
    expect(productMeasurement(...pair(at), NOW).settled_orders).toBe(1)
    expect(productMeasurement(...pair(just), NOW).settled_orders).toBe(0)
  })

  it("isSettled refuses a bad capture time or now", () => {
    expect(isSettled(SETTLED, NOW)).toBe(true)
    expect(isSettled(FRESH, NOW)).toBe(false)
    expect(() => isSettled("x", NOW)).toThrow(/captured_at/)
    expect(() => isSettled(SETTLED, new Date("x"))).toThrow(/now must be/)
  })

  it("gives loss_per_sale from one complete negative order", () => {
    const l = line({ total: "500" })
    const r = orderLineContribution(l, costs(), "10", NO_REFUND, DONE)
    const m = productMeasurement([l], [r], NOW)
    expect(m.verdict).toBe("loss_per_sale")
    expect(m.settled_orders_range).toBeNull()
    expect(m.contribution_total).toBe("-792")
  })

  it("does not call an incomplete line a loss", () => {
    const l = line({ total: "500" })
    const r = orderLineContribution(
      l,
      costs({ unit_shipping: null }),
      "10",
      NO_REFUND,
      DONE
    )
    expect(productMeasurement([l], [r], NOW).verdict).toBe("not_enough_data")
  })

  it("shows no total while a line is incomplete, but the complete-lines sum", () => {
    const { lines, results } = orders(3)
    results[1] = orderLineContribution(
      lines[1],
      costs(),
      "63",
      {
        status: "unknown",
      },
      DONE
    )
    results[2] = orderLineContribution(
      lines[2],
      costs(),
      null,
      {
        status: "unknown",
      },
      DONE
    )
    const m = productMeasurement(lines, results, NOW)
    expect(m.contribution_total).toBeNull()
    expect(m.contribution_complete_lines).toBe("807")
    expect(m.complete_lines).toBe(1)
    expect(m.total_lines).toBe(3)
    expect(m.label).toBe("incomplete")
    expect(m.reasons).toEqual(["refunds_not_checked", "payment_fee_missing"])
    expect(m.revenue).toBe(String(3 * 2499))
  })

  it("has no complete-lines sum, not 0, when no line is complete", () => {
    const l = line()
    const r = orderLineContribution(
      l,
      costs(),
      "63",
      { status: "unknown" },
      DONE
    )
    const m = productMeasurement([l], [r], NOW)
    expect(m.contribution_complete_lines).toBeNull()
    expect(m.contribution_total).toBeNull()
    expect(m.complete_lines).toBe(0)
  })

  it("keeps a report going past an invalid line and adds no units for it", () => {
    const good = line({ line_id: "a" })
    const bad = line({ line_id: "b", order_id: "order_2", quantity: 0 })
    const rs = [good, bad].map((l) =>
      orderLineContribution(l, costs(), "63", NO_REFUND, DONE)
    )
    const m = productMeasurement([good, bad], rs, NOW)
    expect(m.units).toBe(1)
    expect(m.paid_orders).toBe(2)
    expect(m.complete_lines).toBe(1)
    expect(m.contribution_complete_lines).toBe("807")
    expect(m.contribution_total).toBeNull()
    expect(m.reasons).toEqual(["invalid_line"])
    expect(m.label).toBe("incomplete")
  })

  it("counts an order with two lines once and sums units", () => {
    const l1 = line({ line_id: "a", quantity: 2, total: "4998" })
    const l2 = line({ line_id: "b", quantity: 1 })
    const r = [l1, l2].map((l) =>
      orderLineContribution(l, costs(), "50", NO_REFUND, DONE)
    )
    const m = productMeasurement([l1, l2], r, NOW)
    expect(m.paid_orders).toBe(1)
    expect(m.settled_orders).toBe(1)
    expect(m.units).toBe(3)
  })

  it("does not trust an order id seen with two capture times as settled", () => {
    const l1 = line({ line_id: "a", captured_at: SETTLED })
    const l2 = line({ line_id: "b", captured_at: FRESH })
    const r = [l1, l2].map((l) =>
      orderLineContribution(l, costs(), "63", NO_REFUND, DONE)
    )
    const m = productMeasurement([l1, l2], r, NOW)
    expect(m.paid_orders).toBe(1)
    expect(m.settled_orders).toBe(0)
  })

  it("passes the test-data flag through", () => {
    expect(
      productMeasurement(...pair(SETTLED), NOW, { test_data: false }).test_data
    ).toBe(false)
  })

  it("is actual when every input is actual and nothing is estimated", () => {
    const [ls, rs] = pair(SETTLED)
    const r = { ...rs[0], label: "actual" as const }
    expect(productMeasurement(ls, [r], NOW).label).toBe("actual")
  })

  it.each<[string, () => [OrderLineInput[], OrderLineResult[], Date], RegExp]>([
    ["no lines", () => [[], [], NOW], /at least one line/],
    ["an invalid now", () => [...pair(SETTLED), new Date("x")], /now must be/],
    [
      "a missing result",
      () => [pair(SETTLED)[0], [], NOW],
      /exactly one result/,
    ],
    [
      "a duplicate result",
      () => {
        const [ls, rs] = pair(SETTLED)
        const l2 = line({ line_id: "other" })
        return [[...ls, l2], [rs[0], rs[0]], NOW]
      },
      /exactly one result/,
    ],
    [
      "a result for another line",
      () => {
        const [ls, rs] = pair(SETTLED)
        return [ls, [{ ...rs[0], line_id: "zzz" }], NOW]
      },
      /exactly one result/,
    ],
    [
      "a result for another product",
      () => {
        const [ls, rs] = pair(SETTLED)
        return [ls, [{ ...rs[0], product_id: "prod_2" }], NOW]
      },
      /exactly one result/,
    ],
    ...(["product_id", "store_id", "market"] as const).map(
      (
        key
      ): [
        string,
        () => [OrderLineInput[], OrderLineResult[], Date],
        RegExp,
      ] => [
        `mixed ${key}`,
        () => {
          const a = line({ line_id: "a" })
          const b = line({
            line_id: "b",
            [key]: key === "market" ? "de" : "other",
          })
          const rs = [a, b].map((l) =>
            orderLineContribution(l, costs(), "63", NO_REFUND, DONE)
          )
          return [[a, b], rs, NOW]
        },
        /share product, store and market/,
      ]
    ),
    [
      "a bad capture time",
      () => {
        const [, rs] = pair(SETTLED)
        return [[line({ captured_at: "yesterday" })], rs, NOW]
      },
      /captured_at/,
    ],
    [
      "a malformed contribution",
      () => {
        const [ls, rs] = pair(SETTLED)
        return [ls, [{ ...rs[0], contribution: "1.5" }], NOW]
      },
      /contribution/,
    ],
  ])("refuses %s", (_name, build, message) => {
    expect(() => productMeasurement(...build())).toThrow(message)
  })
})

function pair(captured_at: string): [OrderLineInput[], OrderLineResult[]] {
  const l = line({ captured_at })
  return [[l], [orderLineContribution(l, costs(), "63", NO_REFUND, DONE)]]
}
