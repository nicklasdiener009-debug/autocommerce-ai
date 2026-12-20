import {
  assertReturnable,
  returnRefundCap,
  supplierCancelledQuantities,
  withdrawalComplete,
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
  it("B184-06: shipping refunds never exceed the shipping paid, whatever the goodwill", () => {
    for (const paid of [0, 495, 595]) {
      for (const goodwill of [0, 1, paid - 1, paid, paid + 1, 100000]) {
        if (goodwill < 0) continue
        const r = returnRefundCap({
          ordered,
          shipping_total_minor: paid,
          earlier: [],
          lines: full,
          other_refunds_minor: goodwill,
        })
        expect(r.shipping_minor).toBe(Math.max(0, paid - goodwill))
        expect(r.shipping_minor + Math.min(goodwill, paid)).toBeLessThanOrEqual(
          paid
        )
      }
    }
  })
  it("B184-06: free shipping (nothing paid) refunds no shipping", () => {
    const r = returnRefundCap({
      ordered,
      shipping_total_minor: 0,
      earlier: [],
      lines: full,
      other_refunds_minor: 0,
    })
    expect(r).toEqual({ lines_minor: 3420, shipping_minor: 0, max_minor: 3420 })
  })
})

describe("supplier-cancelled lines count as returned for shipping (B165-06)", () => {
  // a: 3 units 10.00, b: 1 unit 24.20, shipping 4.95. b cancelled by the
  // supplier and refunded in full (order_cancelled, 2420 committed).
  const cap = (
    lines: { order_line_id: string; quantity: number }[],
    cancelled: { order_line_id: string; quantity: number }[],
    other_refunds_minor = 2420,
    earlier: { order_line_id: string; quantity: number }[][] = []
  ) =>
    returnRefundCap({
      ordered,
      shipping_total_minor: 495,
      earlier,
      lines,
      cancelled,
      other_refunds_minor,
    })

  it("all lines cancelled by the supplier: the withdrawal is complete with no return", () => {
    expect(
      withdrawalComplete(
        ordered,
        [],
        [
          { order_line_id: "a", quantity: 3 },
          { order_line_id: "b", quantity: 1 },
        ]
      )
    ).toBe(true)
    expect(
      withdrawalComplete(ordered, [], [{ order_line_id: "b", quantity: 1 }])
    ).toBe(false)
  })

  it("mixed: b cancelled, every unit of a returned -> a's lines plus the whole shipping", () => {
    expect(
      cap(
        [{ order_line_id: "a", quantity: 3 }],
        [{ order_line_id: "b", quantity: 1 }]
      )
    ).toEqual({ lines_minor: 1000, shipping_minor: 495, max_minor: 1495 })
    // Without the cancellation the same return gets no shipping (old rule).
    expect(cap([{ order_line_id: "a", quantity: 3 }], []).shipping_minor).toBe(
      0
    )
  })

  it("mixed over several returns: the completing one gets the shipping once", () => {
    const c = [{ order_line_id: "b", quantity: 1 }]
    expect(cap([{ order_line_id: "a", quantity: 1 }], c).shipping_minor).toBe(0)
    const last = cap([{ order_line_id: "a", quantity: 2 }], c, 2420 + 333, [
      [{ order_line_id: "a", quantity: 1 }],
    ])
    expect(last).toEqual({
      lines_minor: 667,
      shipping_minor: 495,
      max_minor: 1162,
    })
  })

  it("partial return with a cancelled line: still no shipping while a unit is kept", () => {
    expect(
      cap(
        [{ order_line_id: "a", quantity: 2 }],
        [{ order_line_id: "b", quantity: 1 }]
      )
    ).toEqual({ lines_minor: 667, shipping_minor: 0, max_minor: 667 })
  })

  it("the cap is never exceeded: shipping at most the shipping paid and the order room", () => {
    // Cancelled quantity above the ordered one is clamped (no extra room).
    const c = [{ order_line_id: "b", quantity: 9 }]
    const a3 = [{ order_line_id: "a", quantity: 3 }]
    expect(cap(a3, c).shipping_minor).toBe(495)
    // Shipping already refunded as goodwill: no second shipping refund.
    expect(cap(a3, c, 2420 + 495).shipping_minor).toBe(0)
    expect(cap(a3, c, 2420 + 200).shipping_minor).toBe(295)
    // Refunds beyond the order total leave nothing.
    expect(cap(a3, c, 99_999)).toEqual({
      lines_minor: 1000,
      shipping_minor: 0,
      max_minor: 1000,
    })
    // The cancelled line adds nothing to the lines value.
    expect(cap([{ order_line_id: "a", quantity: 1 }], c).lines_minor).toBe(333)
  })

  it("reads cancelled units from supplier orders: only `cancelled`, bounded by ordered minus units still delivered", () => {
    const ord = ["a", "b", "c", "d", "e", "f"].map((id) => ({
      order_line_id: id,
      quantity: id === "a" ? 3 : 1,
    }))
    expect(
      supplierCancelledQuantities(ord, [
        // a: 2 units cancelled, 1 still coming from another supplier order.
        { order_line_id: "a", quantity: 2, status: "cancelled" },
        { order_line_id: "a", quantity: 1, status: "accepted" },
        { order_line_id: "b", quantity: 1, status: "cancelled" },
        { order_line_id: "c", quantity: 1, status: "cancellation_requested" }, // parked
        { order_line_id: "d", quantity: 1, status: "rejected" },
        { order_line_id: "e", quantity: 1, status: "cancelled" },
        { order_line_id: "e", quantity: 1, status: "delivered" }, // re-sourced
        { order_line_id: "f", quantity: -1, status: "cancelled" },
        { order_line_id: "x", quantity: 1, status: "cancelled" }, // not on the order
      ])
    ).toEqual([
      { order_line_id: "a", quantity: 2 },
      { order_line_id: "b", quantity: 1 },
    ])
    expect(supplierCancelledQuantities(ord, [])).toEqual([])
  })

  it("IR-W2-191 M1: a line re-sourced more than once and delivered is not cancelled; no shipping while it is kept", () => {
    // a (3 units): two supplier orders cancelled, the third delivered all 3.
    const c = supplierCancelledQuantities(ordered, [
      { order_line_id: "a", quantity: 3, status: "cancelled" },
      { order_line_id: "a", quantity: 3, status: "cancelled" },
      { order_line_id: "a", quantity: 3, status: "delivered" },
    ])
    expect(c).toEqual([])
    // The customer returns b (every other line) and keeps a: lines only.
    expect(cap([{ order_line_id: "b", quantity: 1 }], c, 0)).toEqual({
      lines_minor: 2420,
      shipping_minor: 0,
      max_minor: 2420,
    })
    // Same with a still being delivered by a third order (accepted).
    expect(
      supplierCancelledQuantities(ordered, [
        { order_line_id: "a", quantity: 3, status: "cancelled" },
        { order_line_id: "a", quantity: 3, status: "cancelled" },
        { order_line_id: "a", quantity: 3, status: "accepted" },
      ])
    ).toEqual([])
    // Cancelled twice and never re-sourced: the 3 ordered units, not 6.
    expect(
      supplierCancelledQuantities(ordered, [
        { order_line_id: "a", quantity: 3, status: "cancelled" },
        { order_line_id: "a", quantity: 3, status: "cancelled" },
      ])
    ).toEqual([{ order_line_id: "a", quantity: 3 }])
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

  // B170-09: one reader for both briefs (supplierCancelledQuantities, B165-06).
  // B125-07's case kept: a line whose ordered units a live supplier order
  // still delivers is not counted; a 0-quantity item counts nothing.
  it("counts a line only while no live supplier order still delivers its units", () => {
    const so = [
      { order_line_id: "a", quantity: 1, status: "cancelled" },
      { order_line_id: "b", quantity: 1, status: "cancelled" },
      { order_line_id: "a", quantity: 2, status: "accepted" },
      { order_line_id: "c", quantity: 2, status: "cancelled" },
      { order_line_id: "c", quantity: 0, status: "cancelled" },
    ]
    const ord = (a: number) => [
      { order_line_id: "a", quantity: a },
      { order_line_id: "b", quantity: 1 },
      { order_line_id: "c", quantity: 2 },
    ]
    expect(supplierCancelledQuantities(ord(2), so)).toEqual([
      { order_line_id: "b", quantity: 1 },
      { order_line_id: "c", quantity: 2 },
    ])
    // B165-06 bound: with 3 ordered, the accepted order delivers 2, so the
    // third unit is cancelled and not re-sourced: it counts (1, never more).
    expect(supplierCancelledQuantities(ord(3), so)).toEqual([
      { order_line_id: "a", quantity: 1 },
      { order_line_id: "b", quantity: 1 },
      { order_line_id: "c", quantity: 2 },
    ])
    expect(supplierCancelledQuantities(ord(2), [])).toEqual([])
  })
})
