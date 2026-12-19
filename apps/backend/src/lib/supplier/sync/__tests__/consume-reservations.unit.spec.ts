const levelsRun = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  createInventoryLevelsWorkflow: () => ({ run: jest.fn() }),
  updateInventoryLevelsWorkflow: () => ({ run: (a: unknown) => levelsRun(a) }),
}))

import { Modules } from "@medusajs/framework/utils"
import { consumeReservations } from "../medusa"
import { planShippedConsumption } from "../../../supplier-orders/release-shipped"

/**
 * B157-03: consumeReservations against an in-memory inventory: level first,
 * then reservations, re-planned under the lock; idempotent on replay.
 */
function world(opts: { stocked: number; reservations: number[] }) {
  const state = {
    stocked: opts.stocked,
    res: opts.reservations.map((q, i) => ({
      id: `r${i + 1}`,
      line_item_id: `line_${i + 1}`,
      inventory_item_id: "iitem_1",
      location_id: "sloc_1",
      quantity: q,
    })),
    order: [] as string[],
  }
  const reserved = () => state.res.reduce((s, r) => s + r.quantity, 0)
  const inventory = {
    listReservationItems: async (f: any) =>
      state.res.filter((r) => f.line_item_id.includes(r.line_item_id)),
    listInventoryLevels: async () => [
      {
        inventory_item_id: "iitem_1",
        location_id: "sloc_1",
        stocked_quantity: state.stocked,
        reserved_quantity: reserved(),
      },
    ],
    updateReservationItems: async (u: any[]) => {
      state.order.push("res")
      for (const x of u)
        state.res.find((r) => r.id === x.id)!.quantity = x.quantity
    },
    deleteReservationItems: async (ids: string[]) => {
      state.order.push("res")
      state.res = state.res.filter((r) => !ids.includes(r.id))
    },
  }
  let locked = 0
  const locking = {
    execute: async (_k: string[], fn: () => Promise<unknown>) => {
      locked++
      return fn()
    },
  }
  levelsRun.mockImplementation(async ({ input }: any) => {
    state.order.push("level")
    state.stocked = input.updates[0].stocked_quantity
  })
  const offers = { listSupplierOffers: async () => [] }
  const container = {
    resolve: (k: string) =>
      k === Modules.INVENTORY
        ? inventory
        : k === Modules.LOCKING
          ? locking
          : k === "supplier_offer"
            ? offers
            : k === Modules.STOCK_LOCATION
              ? { listStockLocations: async () => [{ id: "sloc_1" }] }
              : undefined,
  } as any
  return { state, container, reserved, locks: () => locked }
}

const lines = (n: number[]) =>
  new Map(
    n.map((q, i) => [
      `line_${i + 1}`,
      { quantity: q, required: new Map([["iitem_1", 1]]) },
    ])
  )

describe("consumeReservations (B157-03)", () => {
  beforeEach(() => levelsRun.mockReset())

  it("non-supplier item: a parcel works like a Medusa fulfilment, level before reservation", async () => {
    const w = world({ stocked: 10, reservations: [2, 1] })
    const shipped = new Map([["line_1", 2]])
    const out = await consumeReservations(w.container, {
      line_item_ids: ["line_1", "line_2"],
      variantIds: ["var_1"],
      plan: (rows) => planShippedConsumption(rows, lines([2, 1]), shipped),
    })
    expect(out).toHaveLength(1)
    expect(w.state.order).toEqual(["level", "res"])
    expect({ stocked: w.state.stocked, reserved: w.reserved() }).toEqual({
      stocked: 8,
      reserved: 1,
    })
    // Available (stocked - reserved) is unchanged: 7 before and after.
    // Replay: nothing planned, no lock taken, nothing written.
    const locks = w.locks()
    expect(
      await consumeReservations(w.container, {
        line_item_ids: ["line_1", "line_2"],
        variantIds: ["var_1"],
        plan: (rows) => planShippedConsumption(rows, lines([2, 1]), shipped),
      })
    ).toEqual([])
    expect(w.locks()).toBe(locks)
    expect(w.state.stocked).toBe(8)
  })

  it("partial then full shipment of one line", async () => {
    const w = world({ stocked: 5, reservations: [3] })
    const run = (n: number) =>
      consumeReservations(w.container, {
        line_item_ids: ["line_1"],
        variantIds: [],
        plan: (rows) =>
          planShippedConsumption(rows, lines([3]), new Map([["line_1", n]])),
      })
    await run(1)
    expect([w.state.stocked, w.reserved()]).toEqual([4, 2])
    await run(1)
    expect([w.state.stocked, w.reserved()]).toEqual([4, 2])
    await run(3)
    expect([w.state.stocked, w.reserved()]).toEqual([2, 0])
  })

  it("re-plans under the lock: a cancel that deleted the reservation in between leaves nothing", async () => {
    const w = world({ stocked: 4, reservations: [2] })
    let calls = 0
    const out = await consumeReservations(w.container, {
      line_item_ids: ["line_1"],
      variantIds: [],
      plan: (rows) => {
        // First (unlocked) read plans; a cancel then deletes the reservation.
        if (calls++ === 0) {
          const p = planShippedConsumption(
            rows,
            lines([2]),
            new Map([["line_1", 2]])
          )
          w.state.res = []
          return p
        }
        return planShippedConsumption(
          rows,
          lines([2]),
          new Map([["line_1", 2]])
        )
      },
    })
    expect(out).toEqual([])
    expect(w.state.stocked).toBe(4)
    expect(levelsRun).not.toHaveBeenCalled()
  })

  it("IR-W2-175 M1: a reservation at another (own) location is consumed, its stocked untouched", async () => {
    const w = world({ stocked: 7, reservations: [2] })
    w.state.res[0].location_id = "sloc_own"
    const inventory = w.container.resolve(Modules.INVENTORY)
    inventory.listInventoryLevels = async () => [
      {
        inventory_item_id: "iitem_1",
        location_id: "sloc_own",
        stocked_quantity: w.state.stocked,
        reserved_quantity: w.reserved(),
      },
    ]
    const out = await consumeReservations(w.container, {
      line_item_ids: ["line_1"],
      variantIds: [],
      plan: (rows) =>
        planShippedConsumption(rows, lines([2]), new Map([["line_1", 2]])),
    })
    expect(out).toHaveLength(1)
    expect(levelsRun).not.toHaveBeenCalled()
    expect([w.state.stocked, w.reserved()]).toEqual([7, 0])
  })
})
