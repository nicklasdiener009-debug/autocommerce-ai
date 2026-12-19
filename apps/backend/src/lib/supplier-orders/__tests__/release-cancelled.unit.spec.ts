const reconcile = jest.fn(async () => [])
const floor = jest.fn(async () => [])
jest.mock("../../supplier/sync/medusa", () => ({
  reconcileReleasedStock: (...a: unknown[]) => (reconcile as any)(...a),
  restoreReservedFloor: (...a: unknown[]) => (floor as any)(...a),
  resolveStockLocationId: async () => null,
}))

import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { SUPPLIER_ORDER_MODULE } from "../../../modules/supplier-order"
import { releaseSupplierCancelledReservations } from "../release-cancelled"

type SO = {
  id: string
  status: string
  items: { order_line_id: string; quantity: number }[]
}

function world(reads: SO[][], reservations: string[] = ["l_b"]) {
  let n = 0
  const current = () => reads[Math.min(n, reads.length - 1)]
  const deleted: string[][] = []
  const held = new Set(reservations)
  const so = {
    listScoped: jest.fn(async () => {
      const list = current()
      return { supplier_orders: list.map(({ id, status }) => ({ id, status })) }
    }),
    getSupplierOrder: jest.fn(async (id: string) => {
      const found = current().find((o) => o.id === id)!
      return found
    }),
  }
  const inventory = {
    listReservationItems: jest.fn(async (f: { line_item_id: string[] }) =>
      f.line_item_id
        .filter((l) => held.has(l))
        .map((l) => ({ line_item_id: l, inventory_item_id: `inv_${l}` }))
    ),
    deleteReservationItemsByLineItem: jest.fn(async (ids: string[]) => {
      deleted.push(ids)
      ids.forEach((i) => held.delete(i))
    }),
  }
  const locking = {
    execute: jest.fn(async (_k: string[], fn: () => Promise<void>) => {
      n++ // the next supplier-order read happens under the lock
      await fn()
    }),
  }
  const query = {
    graph: jest.fn(async () => ({
      data: [
        {
          items: [
            { id: "l_a", variant_id: "v_a", quantity: 1 },
            { id: "l_b", variant_id: "v_b", quantity: 2 },
          ],
        },
      ],
    })),
  }
  const container = {
    resolve: (k: string) =>
      ({
        [SUPPLIER_ORDER_MODULE]: so,
        [Modules.INVENTORY]: inventory,
        [Modules.LOCKING]: locking,
        [ContainerRegistrationKeys.QUERY]: query,
      })[k],
  }
  return { container: container as any, deleted, held }
}

const A: SO = {
  id: "so_a",
  status: "accepted",
  items: [{ order_line_id: "l_a", quantity: 1 }],
}
const B1 = (status: string): SO => ({
  id: "so_b1",
  status,
  items: [{ order_line_id: "l_b", quantity: 2 }],
})
const B2 = (status: string): SO => ({
  id: "so_b2",
  status,
  items: [{ order_line_id: "l_b", quantity: 2 }],
})

beforeEach(() => {
  reconcile.mockClear()
  floor.mockClear()
})

describe("releaseSupplierCancelledReservations", () => {
  it("releases a line cancelled in full at every supplier holding it, once", async () => {
    const w = world([[A, B1("cancelled")]])
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual(["l_b"])
    expect(w.deleted).toEqual([["l_b"]])
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), ["v_b"], {
      releasing: ["l_b"],
    })
    expect(floor).not.toHaveBeenCalled()
    // A replay finds no reservation and deletes nothing.
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual([])
    expect(w.deleted).toHaveLength(1)
  })

  it("keeps a line that a live generation still holds (re-routed)", async () => {
    const w = world([[A, B1("cancelled"), B2("accepted")]])
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual([])
    expect(w.deleted).toEqual([])
    expect(reconcile).not.toHaveBeenCalled()
  })

  it("fails closed when a new generation appears before the lock: keeps the reservation, restores the floor", async () => {
    const w = world([
      [A, B1("cancelled")],
      [A, B1("cancelled"), B2("draft")],
    ])
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual([])
    expect(w.deleted).toEqual([])
    expect(w.held.has("l_b")).toBe(true)
    expect(floor).toHaveBeenCalledWith(expect.anything(), ["v_b"])
  })

  it("counts a rejected holder as still holding (no release)", async () => {
    const w = world([[A, B1("cancelled"), B2("rejected")]])
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual([])
    expect(w.deleted).toEqual([])
  })

  it("does nothing without a cancelled supplier order", async () => {
    const w = world([[A, B1("accepted")]])
    expect(
      await releaseSupplierCancelledReservations(w.container, "s", "o")
    ).toEqual([])
    expect(reconcile).not.toHaveBeenCalled()
  })

  it("restores the floor and rethrows when the locked step fails (IR-W2-276 M1)", async () => {
    const w = world([[A, B1("cancelled")]])
    const locking = w.container.resolve("locking")
    locking.execute.mockImplementationOnce(async () => {
      throw new Error("lock conflict")
    })
    await expect(
      releaseSupplierCancelledReservations(w.container, "s", "o")
    ).rejects.toThrow("lock conflict")
    expect(w.deleted).toEqual([])
    expect(floor).toHaveBeenCalledWith(expect.anything(), ["v_b"])
  })

  it("locks the inventory items of the held reservations", async () => {
    const w = world([[A, B1("cancelled")]])
    await releaseSupplierCancelledReservations(w.container, "s", "o")
    expect(w.container.resolve("locking").execute).toHaveBeenCalledWith(
      ["inv_l_b"],
      expect.any(Function)
    )
  })
})
