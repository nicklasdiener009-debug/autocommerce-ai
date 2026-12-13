const reconcile = jest.fn()
jest.mock("../../lib/supplier/sync/medusa", () => ({
  reconcileReleasedStock: (...a: unknown[]) => reconcile(...a),
}))

import supplierStockRelease, { config } from "../supplier-stock-release"

function setup(items: unknown, fail = false) {
  const logger = { info: jest.fn(), warn: jest.fn() }
  const graph = jest.fn(async () => {
    if (fail) throw new TypeError("db down")
    return { data: items === undefined ? [] : [{ items }] }
  })
  const container = {
    resolve: (k: string) => (k === "logger" ? logger : { graph }),
  }
  const run = (id: unknown) =>
    supplierStockRelease({
      event: { name: "order.canceled", data: { id } },
      container,
    } as never)
  return { logger, graph, run }
}

describe("supplier stock release subscriber (B128-01)", () => {
  beforeEach(() => reconcile.mockReset())

  it("listens to order.canceled", () => {
    expect(config.event).toBe("order.canceled")
  })

  it("ignores events without an order id", async () => {
    const s = setup([])
    await s.run(undefined)
    await s.run("cart_1")
    expect(s.graph).not.toHaveBeenCalled()
    expect(reconcile).not.toHaveBeenCalled()
  })

  it("reconciles the order's variants and logs only a change", async () => {
    const s = setup([{ variant_id: "v1" }, { variant_id: null }, null])
    reconcile.mockResolvedValueOnce(["v1"])
    await s.run("order_1")
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), ["v1"])
    expect(s.logger.info).toHaveBeenCalledTimes(1)
    reconcile.mockResolvedValueOnce([])
    await s.run("order_1")
    expect(s.logger.info).toHaveBeenCalledTimes(1)
  })

  it("handles a missing order", async () => {
    const s = setup(undefined)
    reconcile.mockResolvedValueOnce([])
    await s.run("order_2")
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), [])
  })

  it("logs a failure without its message and does not throw", async () => {
    const s = setup([], true)
    await s.run("order_3")
    expect(s.logger.warn).toHaveBeenCalledWith(
      "supplier-stock-release: order_3 not reconciled (TypeError)"
    )
    reconcile.mockRejectedValueOnce(undefined)
    const t = setup([{ variant_id: "v" }])
    await t.run("order_4")
    expect(t.logger.warn).toHaveBeenCalledWith(
      "supplier-stock-release: order_4 not reconciled (error)"
    )
  })
})
