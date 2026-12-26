import {
  planShippedConsumption,
  shippedUnitsByLine,
  type LineFacts,
  type ReservationRow,
} from "../release-shipped"

/** B157-03: reservations consumed by supplier parcels, per line, idempotent. */

const trace = (
  sos: Array<{
    items: Array<[string, string]>
    parcels: Array<Array<[string, number]>>
  }>
) => ({
  supplier_orders: sos.map((s) => ({
    items: s.items.map(([id, order_line_id]) => ({ id, order_line_id })),
    shipments: s.parcels.map((p) => ({
      items: p.map(([supplier_order_item_id, quantity]) => ({
        supplier_order_item_id,
        quantity,
      })),
    })),
  })),
})

const res = (
  id: string,
  line: string,
  quantity: number,
  item = "iitem_1"
): ReservationRow => ({
  id,
  line_item_id: line,
  inventory_item_id: item,
  location_id: "sloc_1",
  quantity,
})

const line = (quantity: number, rq = 1, item = "iitem_1"): LineFacts => ({
  quantity,
  required: new Map([[item, rq]]),
})

/** Applies a plan to the reservations, as the inventory module would. */
const apply = (
  rows: ReservationRow[],
  plan: ReturnType<typeof planShippedConsumption>
) =>
  rows
    .map((r) => {
      const c = plan.find((p) => p.reservation_id === r.id)
      return c ? { ...r, quantity: c.to } : r
    })
    .filter((r) => r.quantity > 0)

describe("shippedUnitsByLine", () => {
  it("sums parcels per customer line across supplier orders and parcels", () => {
    const m = shippedUnitsByLine(
      trace([
        {
          items: [
            ["soi_a", "line_a"],
            ["soi_b", "line_b"],
          ],
          parcels: [
            [["soi_a", 1]],
            [
              ["soi_a", 1],
              ["soi_b", 3],
            ],
          ],
        },
        { items: [["soi_c", "line_a"]], parcels: [[["soi_c", 2]]] },
      ])
    )
    expect(m).toEqual(
      new Map([
        ["line_a", 4],
        ["line_b", 3],
      ])
    )
  })

  it("ignores unknown items and invalid quantities", () => {
    const m = shippedUnitsByLine(
      trace([
        {
          items: [["soi_a", "line_a"]],
          parcels: [
            [
              ["soi_x", 2],
              ["soi_a", 0],
              ["soi_a", 1.5],
            ],
          ],
        },
      ])
    )
    expect(m.size).toBe(0)
  })
})

describe("planShippedConsumption", () => {
  it("a full shipment deletes the line's reservation; other lines are untouched", () => {
    const rows = [res("r1", "line_a", 2), res("r2", "line_b", 1)]
    const plan = planShippedConsumption(
      rows,
      new Map([
        ["line_a", line(2)],
        ["line_b", line(1)],
      ]),
      new Map([["line_a", 2]])
    )
    expect(plan).toEqual([
      {
        reservation_id: "r1",
        line_item_id: "line_a",
        inventory_item_id: "iitem_1",
        location_id: "sloc_1",
        from: 2,
        to: 0,
      },
    ])
  })

  it("partial shipments consume only the shipped units, then the rest", () => {
    let rows = [res("r1", "line_a", 3)]
    const lines = new Map([["line_a", line(3)]])
    const p1 = planShippedConsumption(rows, lines, new Map([["line_a", 1]]))
    expect(p1.map((c) => [c.from, c.to])).toEqual([[3, 2]])
    rows = apply(rows, p1)
    const p2 = planShippedConsumption(rows, lines, new Map([["line_a", 3]]))
    expect(p2.map((c) => [c.from, c.to])).toEqual([[2, 0]])
    rows = apply(rows, p2)
    expect(rows).toEqual([])
  })

  it("is idempotent: a replay or a second event for the same parcel plans nothing", () => {
    const lines = new Map([["line_a", line(3)]])
    const shipped = new Map([["line_a", 1]])
    let rows = [res("r1", "line_a", 3)]
    rows = apply(rows, planShippedConsumption(rows, lines, shipped))
    expect(rows[0].quantity).toBe(2)
    expect(planShippedConsumption(rows, lines, shipped)).toEqual([])
    expect(planShippedConsumption(rows, lines, shipped)).toEqual([])
  })

  it("never plans below zero nor above the reservation (over-reported shipping)", () => {
    const rows = [res("r1", "line_a", 1)]
    const plan = planShippedConsumption(
      rows,
      new Map([["line_a", line(2)]]),
      new Map([["line_a", 9]])
    )
    expect(plan.map((c) => [c.from, c.to])).toEqual([[1, 0]])
    // Reservation already below what the remaining units need: nothing.
    expect(
      planShippedConsumption(
        rows,
        new Map([["line_a", line(5)]]),
        new Map([["line_a", 1]])
      )
    ).toEqual([])
  })

  it("respects the required quantity per inventory item (bundles)", () => {
    const rows = [res("r1", "line_a", 6, "iitem_k")]
    const plan = planShippedConsumption(
      rows,
      new Map([["line_a", line(3, 2, "iitem_k")]]),
      new Map([["line_a", 1]])
    )
    expect(plan.map((c) => [c.from, c.to])).toEqual([[6, 4]])
  })

  it("leaves an item with an unknown required quantity or line alone", () => {
    const rows = [res("r1", "line_a", 2, "iitem_other")]
    expect(
      planShippedConsumption(
        rows,
        new Map([["line_a", line(2)]]),
        new Map([["line_a", 2]])
      )
    ).toEqual([])
    expect(
      planShippedConsumption(
        [res("r1", "line_z", 2)],
        new Map(),
        new Map([["line_z", 2]])
      )
    ).toEqual([])
  })

  it("after a cancel deleted the reservations there is nothing to consume", () => {
    expect(
      planShippedConsumption(
        [],
        new Map([["line_a", line(2)]]),
        new Map([["line_a", 2]])
      )
    ).toEqual([])
  })

  it("splits the budget over several reservations of one line deterministically", () => {
    const rows = [res("r2", "line_a", 2), res("r1", "line_a", 2)]
    const plan = planShippedConsumption(
      rows,
      new Map([["line_a", line(4)]]),
      new Map([["line_a", 3]])
    )
    expect(plan.map((c) => [c.reservation_id, c.from, c.to])).toEqual([
      ["r1", 2, 1],
      ["r2", 2, 0],
    ])
  })
})
