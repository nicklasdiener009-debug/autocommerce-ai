import { checkRefundAmount, refundCapacity } from "../refunds"
import {
  assertReturnable,
  returnRefundCap,
  supplierCancelledUnits,
} from "../returns"

const ordered = [
  { order_line_id: "a", quantity: 3, total_minor: 1000 },
  { order_line_id: "b", quantity: 1, total_minor: 2420 },
]

describe("return quantities (B119-08 D2)", () => {
  it("counts earlier live returns of the line", () => {
    const q = ordered.map(({ order_line_id, quantity }) => ({
      order_line_id,
      quantity,
    }))
    expect(() =>
      assertReturnable(
        q,
        [[{ order_line_id: "a", quantity: 2 }]],
        [{ order_line_id: "a", quantity: 1 }]
      )
    ).not.toThrow()
    try {
      assertReturnable(
        q,
        [[{ order_line_id: "a", quantity: 2 }]],
        [{ order_line_id: "a", quantity: 2 }]
      )
      throw new Error("did not throw")
    } catch (e: any) {
      expect([e.code, e.status, e.details]).toEqual([
        "quantity_exceeds_returnable",
        409,
        { order_line_id: "a", returnable: 1 },
      ])
    }
    expect(() =>
      assertReturnable(
        q,
        [[{ order_line_id: "b", quantity: 1 }]],
        [{ order_line_id: "b", quantity: 1 }]
      )
    ).toThrow("more than is left")
  })
})

describe("refund cap of a return (B119-08 D1)", () => {
  it("partial return: the returned share of the line, no shipping", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        lines: [{ order_line_id: "a", quantity: 1 }],
      })
    ).toEqual({ lines_minor: 333, shipping_minor: 0, max_minor: 333 })
  })

  it("phase-b B-04 shape: 1 of 2 mugs (2 x 12.95 + 4.95 shipping, captured 30.85) caps at 12.95, so half the capture (15.42) is refused", () => {
    const cap = returnRefundCap({
      ordered: [{ order_line_id: "mug", quantity: 2, total_minor: 2590 }],
      shipping_total_minor: 495,
      earlier: [],
      lines: [{ order_line_id: "mug", quantity: 1 }],
    })
    expect(cap).toEqual({
      lines_minor: 1295,
      shipping_minor: 0,
      max_minor: 1295,
    })
    expect(Math.floor((2590 + 495) / 2)).toBeGreaterThan(cap.max_minor)
  })
  it("successive returns of a line add up to its total exactly; the completing return adds shipping once", () => {
    const r1 = [{ order_line_id: "a", quantity: 1 }]
    const r2 = [
      { order_line_id: "a", quantity: 1 },
      { order_line_id: "b", quantity: 1 },
    ]
    const r3 = [{ order_line_id: "a", quantity: 1 }]
    const c1 = returnRefundCap({
      ordered,
      shipping_total_minor: 495,
      earlier: [],
      lines: r1,
    })
    const c2 = returnRefundCap({
      ordered,
      shipping_total_minor: 495,
      earlier: [r1],
      lines: r2,
    })
    const c3 = returnRefundCap({
      ordered,
      shipping_total_minor: 495,
      earlier: [r1, r2],
      lines: r3,
    })
    expect([c1.lines_minor, c2.lines_minor, c3.lines_minor]).toEqual([
      333,
      334 + 2420,
      333,
    ])
    expect(c1.lines_minor + c2.lines_minor + c3.lines_minor).toBe(3420)
    expect([c1.shipping_minor, c2.shipping_minor, c3.shipping_minor]).toEqual([
      0, 0, 495,
    ])
    expect(c3.max_minor).toBe(828)
  })

  it("full withdrawal in one return: every line plus standard shipping", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        lines: [
          { order_line_id: "a", quantity: 3 },
          { order_line_id: "b", quantity: 1 },
        ],
      })
    ).toEqual({ lines_minor: 3420, shipping_minor: 495, max_minor: 3915 })
  })

  it("fails closed on unreadable totals", () => {
    for (const bad of [
      {
        ordered: [{ order_line_id: "a", quantity: 1, total_minor: null }],
        shipping_total_minor: 0,
      },
      {
        ordered: [{ order_line_id: "a", quantity: 1, total_minor: 100 }],
        shipping_total_minor: null,
      },
    ])
      expect(() =>
        returnRefundCap({
          ...bad,
          earlier: [],
          lines: [{ order_line_id: "a", quantity: 1 }],
        })
      ).toThrow("could not be read")
    // Shipping is only read when the return completes the order.
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: null,
        earlier: [],
        lines: [{ order_line_id: "b", quantity: 1 }],
      }).max_minor
    ).toBe(2420)
  })
})

describe("shipping across the order (IR-W2-109 L3)", () => {
  const full = [
    { order_line_id: "a", quantity: 3 },
    { order_line_id: "b", quantity: 1 },
  ]
  const cap = (other_refunds_minor: number) =>
    returnRefundCap({
      ordered,
      shipping_total_minor: 495,
      earlier: [],
      lines: full,
      other_refunds_minor,
    })
  it("no earlier refunds: the whole shipping", () => {
    expect(cap(0)).toEqual({
      lines_minor: 3420,
      shipping_minor: 495,
      max_minor: 3915,
    })
  })
  it("a goodwill refund reduces the shipping left, never below 0", () => {
    expect(cap(495).shipping_minor).toBe(0)
    expect(cap(200).shipping_minor).toBe(295)
    expect(cap(5000).shipping_minor).toBe(0)
  })
  it("an unreadable amount fails closed", () => {
    expect(() => cap(-1)).toThrow("could not be read")
  })
})

describe("supplier-cancelled units count as returned (B125-07)", () => {
  const cancelledB = [{ order_line_id: "b", quantity: 1 }]

  it("returning every delivered unit completes the order when the rest was supplier-cancelled and refunded", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        cancelled: cancelledB,
        // b (2420) was refunded by the order_cancelled refund
        other_refunds_minor: 2420,
        lines: [{ order_line_id: "a", quantity: 3 }],
      })
    ).toEqual({ lines_minor: 1000, shipping_minor: 495, max_minor: 1495 })
  })

  it("without cancelled units the same return is partial (no shipping)", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        other_refunds_minor: 2420,
        lines: [{ order_line_id: "a", quantity: 3 }],
      }).shipping_minor
    ).toBe(0)
  })

  it("a cancelled unit is already refunded: returning it adds nothing", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        cancelled: [{ order_line_id: "a", quantity: 1 }],
        lines: [{ order_line_id: "a", quantity: 3 }],
      }).lines_minor
    ).toBe(667)
  })

  it("shipping stays within the room left after the cancel refund", () => {
    expect(
      returnRefundCap({
        ordered,
        shipping_total_minor: 495,
        earlier: [],
        cancelled: cancelledB,
        // cancel refund also paid back 300 of shipping
        other_refunds_minor: 2720,
        lines: [{ order_line_id: "a", quantity: 3 }],
      }).shipping_minor
    ).toBe(195)
  })

  it("counts a line only while every supplier order holding it is cancelled", () => {
    expect(
      supplierCancelledUnits([
        {
          status: "cancelled",
          items: [
            { order_line_id: "a", quantity: 1 },
            { order_line_id: "b", quantity: 1 },
          ],
        },
        { status: "accepted", items: [{ order_line_id: "a", quantity: 2 }] },
        {
          status: "cancelled",
          items: [
            { order_line_id: "c", quantity: 2 },
            { order_line_id: "c", quantity: 0 },
          ],
        },
      ])
    ).toEqual([
      { order_line_id: "b", quantity: 1 },
      { order_line_id: "c", quantity: 2 },
    ])
    expect(supplierCancelledUnits([])).toEqual([])
  })
})

/**
 * FINAL-04 (D-065): shipping refunds of an order never exceed the shipping
 * paid, whatever mix of goodwill and return refunds an admin makes. The
 * service checks a return-linked refund against returnRefundCap (with every
 * other committed refund of the order) and every refund against the
 * captured capacity; this replays both checks over seeded random sequences.
 * Plain goodwill has no shipping label: it is bounded by the captured money
 * only, and counts against the shipping room of a later completing return
 * (lines-first attribution).
 */
describe("D-065: goodwill and return refunds never refund more shipping than paid (FINAL-04)", () => {
  const SHIP = 495
  const LINES = ordered.reduce((s, l) => s + l.total_minor, 0)
  const CAPTURED = LINES + SHIP

  function lcg(seed: number) {
    let x = seed >>> 0
    return (n: number) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0
      return x % n
    }
  }

  it("over 2000 random sequences: total <= captured, return refunds <= returned lines + remaining shipping", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const rnd = lcg(seed)
      const returned = new Map<string, number>()
      const earlier: { order_line_id: string; quantity: number }[][] = []
      let committed = 0
      let linkedShipping = 0
      for (let step = 0; step < 6; step++) {
        const capacity = refundCapacity({
          captured_minor: CAPTURED,
          provider_refunded_minor: 0,
          committed_minor: committed,
        })
        if (rnd(2) === 0) {
          // goodwill, any amount, sometimes above the shipping paid
          const amount = 1 + rnd(1500)
          try {
            checkRefundAmount(amount, capacity)
            committed += amount
          } catch (e) {
            expect(amount).toBeGreaterThan(capacity)
          }
          continue
        }
        const lines = ordered
          .map((o) => ({
            order_line_id: o.order_line_id,
            quantity: Math.min(
              rnd(o.quantity + 1),
              o.quantity - (returned.get(o.order_line_id) ?? 0)
            ),
          }))
          .filter((l) => l.quantity > 0)
        if (!lines.length) continue
        const cap = returnRefundCap({
          ordered,
          shipping_total_minor: SHIP,
          earlier,
          lines,
          other_refunds_minor: committed,
        })
        expect(cap.shipping_minor).toBeLessThanOrEqual(SHIP)
        // admins ask for the cap, a bit more, or less
        const amount = Math.max(1, cap.max_minor + rnd(300) - 150)
        if (amount > cap.max_minor) continue // refund_exceeds_return
        try {
          checkRefundAmount(amount, capacity)
        } catch {
          continue // refund_exceeds_captured
        }
        committed += amount
        linkedShipping += Math.max(0, amount - cap.lines_minor)
        earlier.push(lines)
        for (const l of lines)
          returned.set(
            l.order_line_id,
            (returned.get(l.order_line_id) ?? 0) + l.quantity
          )
      }
      expect(committed).toBeLessThanOrEqual(CAPTURED)
      expect(linkedShipping).toBeLessThanOrEqual(SHIP)
      // lines-first: what the order's refunds took beyond its lines is shipping
      expect(Math.max(0, committed - LINES)).toBeLessThanOrEqual(SHIP)
    }
  })

  it("plain goodwill is capped by the captured money, not by the shipping paid", () => {
    expect(() =>
      checkRefundAmount(
        SHIP + 1,
        refundCapacity({
          captured_minor: CAPTURED,
          provider_refunded_minor: 0,
          committed_minor: 0,
        })
      )
    ).not.toThrow()
    expect(() =>
      checkRefundAmount(
        CAPTURED + 1,
        refundCapacity({
          captured_minor: CAPTURED,
          provider_refunded_minor: 0,
          committed_minor: 0,
        })
      )
    ).toThrow("captured")
  })

  it("goodwill of the full shipping before a completing return leaves no shipping in the return cap", () => {
    const c = returnRefundCap({
      ordered,
      shipping_total_minor: SHIP,
      earlier: [],
      lines: ordered.map(({ order_line_id, quantity }) => ({
        order_line_id,
        quantity,
      })),
      other_refunds_minor: SHIP,
    })
    expect(c).toEqual({
      lines_minor: LINES,
      shipping_minor: 0,
      max_minor: LINES,
    })
  })
})
