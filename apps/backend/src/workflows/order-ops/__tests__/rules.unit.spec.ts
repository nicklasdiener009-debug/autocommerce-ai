import fc from "fast-check"
import { ORDER_OPS } from "../../../lib/order-ops/states"
import {
  backoffMs,
  deriveNotices,
  fulfilmentPath,
  fulfilmentProgress,
  noticeSuperseded,
  parcelDelayed,
  reasonCode,
  type TraceShipment,
  type TraceSupplierOrder,
} from "../rules"

const NOW = new Date("2026-12-11T12:00:00Z")

const parcel = (
  id: string,
  items: [string, number][],
  over: Partial<TraceShipment> = {}
): TraceShipment => ({
  id,
  status: "in_transit",
  estimated_delivery: null,
  items: items.map(([supplier_order_item_id, quantity]) => ({
    supplier_order_item_id,
    quantity,
  })),
  ...over,
})

const so = (
  id: string,
  items: [string, number][],
  shipments: TraceShipment[] = [],
  status = "accepted"
): TraceSupplierOrder => ({
  id,
  status,
  items: items.map(([iid, quantity]) => ({ id: iid, quantity })),
  shipments,
})

describe("fulfilmentProgress", () => {
  it("counts ordered, shipped and delivered units over live supplier orders", () => {
    const p = fulfilmentProgress([
      so(
        "so1",
        [
          ["i1", 2],
          ["i2", 1],
        ],
        [parcel("p1", [["i1", 2]], { status: "delivered" })]
      ),
      so("so2", [["i3", 5]], [parcel("p2", [["i3", 5]])], "rejected"),
    ])
    expect(p).toEqual({
      ordered: 3,
      shipped: 2,
      delivered: 2,
      any_shipped: true,
      all_shipped: false,
      all_delivered: false,
    })
  })

  it("never counts more than ordered per item and treats no lines as not shipped", () => {
    expect(
      fulfilmentProgress([so("so1", [["i1", 1]], [parcel("p1", [["i1", 4]])])])
        .shipped
    ).toBe(1)
    expect(fulfilmentProgress([])).toMatchObject({
      all_shipped: false,
      all_delivered: false,
      any_shipped: false,
    })
  })

  it("property: delivered <= shipped <= ordered", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            q: fc.integer({ min: 1, max: 5 }),
            s: fc.integer({ min: 0, max: 7 }),
            d: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 }
        ),
        (lines) => {
          const items = lines.map((l, i) => [`i${i}`, l.q] as [string, number])
          const shipments = lines
            .filter((l) => l.s > 0)
            .map((l, i) =>
              parcel(`p${i}`, [[`i${lines.indexOf(l)}`, l.s]], {
                status: l.d ? "delivered" : "in_transit",
              })
            )
          const p = fulfilmentProgress([so("so", items, shipments)])
          return (
            p.delivered <= p.shipped &&
            p.shipped <= p.ordered &&
            (!p.all_delivered || p.all_shipped)
          )
        }
      )
    )
  })
})

describe("fulfilmentPath", () => {
  const p = (any: boolean, all: boolean, delivered: boolean) => ({
    ordered: 1,
    shipped: 0,
    delivered: 0,
    any_shipped: any,
    all_shipped: all,
    all_delivered: delivered,
  })

  it("maps progress to the frozen order_ops edges", () => {
    expect(fulfilmentPath("in_fulfilment", p(false, false, false))).toBeNull()
    expect(fulfilmentPath("in_fulfilment", p(true, false, false))).toEqual([
      "partially_fulfilled",
    ])
    expect(fulfilmentPath("in_fulfilment", p(true, true, false))).toEqual([
      "partially_fulfilled",
      "fulfilled",
    ])
    expect(fulfilmentPath("in_fulfilment", p(true, true, true))).toEqual([
      "partially_fulfilled",
      "fulfilled",
      "completed",
    ])
    expect(
      fulfilmentPath("partially_fulfilled", p(true, false, false))
    ).toBeNull()
    expect(fulfilmentPath("partially_fulfilled", p(true, true, false))).toEqual(
      ["fulfilled"]
    )
    expect(fulfilmentPath("fulfilled", p(true, true, false))).toBeNull()
    expect(fulfilmentPath("fulfilled", p(true, true, true))).toEqual([
      "completed",
    ])
    expect(fulfilmentPath("routed", p(true, true, true))).toBeNull()
  })

  it("property: every path it returns is allowed by the frozen table", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "in_fulfilment" as const,
          "partially_fulfilled" as const,
          "fulfilled" as const
        ),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (status, a, b, c) => {
          const path = fulfilmentPath(status, p(a || b || c, b || c, c))
          if (!path) return true
          let from = status as string
          for (const to of path) {
            if (!ORDER_OPS.canTransition(from as never, to)) return false
            from = to
          }
          return true
        }
      )
    )
  })
})

describe("parcelDelayed and deriveNotices", () => {
  it("flags trouble statuses and passed estimates, never delivered parcels", () => {
    expect(parcelDelayed(parcel("p", [], { status: "exception" }), NOW)).toBe(
      true
    )
    expect(parcelDelayed(parcel("p", [], { status: "lost" }), NOW)).toBe(true)
    expect(
      parcelDelayed(
        parcel("p", [], {
          status: "delivered",
          estimated_delivery: "2026-12-01T00:00:00Z",
        }),
        NOW
      )
    ).toBe(false)
    expect(
      parcelDelayed(
        parcel("p", [], { estimated_delivery: "2026-12-10T00:00:00Z" }),
        NOW
      )
    ).toBe(true)
    expect(
      parcelDelayed(
        parcel("p", [], { estimated_delivery: new Date("2026-12-12") }),
        NOW
      )
    ).toBe(false)
    expect(
      parcelDelayed(parcel("p", [], { estimated_delivery: "not a date" }), NOW)
    ).toBe(false)
    expect(parcelDelayed(parcel("p", []), NOW)).toBe(false)
  })

  it("partial per parcel while open, shipped once complete, delivered at the end", () => {
    const one = so(
      "so1",
      [
        ["i1", 2],
        ["i2", 1],
      ],
      [parcel("p1", [["i1", 2]])]
    )
    expect(deriveNotices("o1", "s1", [one], NOW)).toEqual([
      {
        order_id: "o1",
        store_id: "s1",
        kind: "partially_shipped",
        subject_ref: "p1",
      },
    ])
    const two = so(
      "so1",
      [
        ["i1", 2],
        ["i2", 1],
      ],
      [
        parcel("p1", [["i1", 2]]),
        parcel("p2", [["i2", 1]], { estimated_delivery: "2026-12-01" }),
      ]
    )
    expect(
      deriveNotices("o1", "s1", [two], NOW).map(
        (n) => n.kind + ":" + n.subject_ref
      )
    ).toEqual(["shipped:o1", "delayed:p2"])
    const done = so(
      "so1",
      [["i1", 1]],
      [parcel("p1", [["i1", 1]], { status: "delivered" })]
    )
    expect(deriveNotices("o1", "s1", [done], NOW).map((n) => n.kind)).toEqual([
      "delivered",
    ])
    const dead = so(
      "so2",
      [["i9", 1]],
      [parcel("p9", [["i9", 1]], { status: "lost" })],
      "rejected"
    )
    expect(deriveNotices("o1", "s1", [dead], NOW)).toEqual([])
  })
})

describe("backoffMs and reasonCode", () => {
  it("doubles from the base and caps", () => {
    expect(backoffMs(0, 1000, 10_000)).toBe(1000)
    expect(backoffMs(2, 1000, 10_000)).toBe(4000)
    expect(backoffMs(10, 1000, 10_000)).toBe(10_000)
    expect(backoffMs(-3, 1000, 10_000)).toBe(1000)
    expect(backoffMs(99, 1, Number.MAX_SAFE_INTEGER)).toBe(2 ** 30)
  })

  it("normalises untrusted reasons and falls back", () => {
    expect(reasonCode("Paused By Owner!", "x")).toBe("paused_by_owner_")
    expect(reasonCode("", "fallback")).toBe("fallback")
    expect(reasonCode(undefined, "fallback")).toBe("fallback")
    expect(reasonCode("a".repeat(200), "x")).toHaveLength(96)
  })
})

describe("noticeSuperseded", () => {
  it("drops partial and delay notices that later events made untrue", () => {
    expect(noticeSuperseded("partially_shipped", ["shipped"])).toBe(true)
    expect(noticeSuperseded("partially_shipped", ["delivered"])).toBe(true)
    expect(noticeSuperseded("partially_shipped", ["delayed"])).toBe(false)
    expect(noticeSuperseded("delayed", ["delivered"])).toBe(true)
    expect(noticeSuperseded("delayed", ["shipped"])).toBe(false)
    expect(noticeSuperseded("shipped", ["delivered"])).toBe(false)
    expect(noticeSuperseded("delivered", [])).toBe(false)
  })
})
