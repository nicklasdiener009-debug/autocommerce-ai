const reconcile = jest.fn()
const lines = jest.fn()
jest.mock("../../lib/supplier/sync/medusa", () => ({
  reconcileReleasedStock: (...a: unknown[]) => reconcile(...a),
  orderLines: (...a: unknown[]) => lines(...a),
}))

import supplierStockRelease, { config } from "../supplier-stock-release"

function setup() {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const container = { resolve: () => logger }
  const run = (data: Record<string, unknown>, name = "order.canceled") =>
    supplierStockRelease({ event: { name, data }, container } as never)
  return { logger, run }
}

describe("supplier stock release subscriber (B128-01, B135-08)", () => {
  beforeEach(() => {
    reconcile.mockReset()
    lines.mockReset()
    lines.mockResolvedValue({ variantIds: ["v1"], lineItemIds: ["li_1"] })
  })

  it("listens to order.canceled and order-edit.confirmed", () => {
    expect(config.event).toEqual(["order.canceled", "order-edit.confirmed"])
  })

  it("ignores events without an order id", async () => {
    const s = setup()
    await s.run({})
    await s.run({ id: "cart_1" })
    await s.run({ order_id: 5 }, "order-edit.confirmed")
    expect(lines).not.toHaveBeenCalled()
    expect(reconcile).not.toHaveBeenCalled()
  })

  it("reconciles the order's variants and logs only a change", async () => {
    const s = setup()
    reconcile.mockResolvedValueOnce(["v1"])
    await s.run({ id: "order_1" })
    expect(lines).toHaveBeenCalledWith(expect.anything(), "order_1")
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), ["v1"])
    expect(s.logger.info).toHaveBeenCalledTimes(1)
    // Replay of the same event: nothing left to lower, nothing logged.
    reconcile.mockResolvedValueOnce([])
    await s.run({ id: "order_1" })
    expect(s.logger.info).toHaveBeenCalledTimes(1)
  })

  it("B135-08: an order edit (order_id payload) reconciles the edited order", async () => {
    const s = setup()
    reconcile.mockResolvedValueOnce([])
    await s.run(
      { order_id: "order_9", actions: [{ action: "ITEM_UPDATE" }] },
      "order-edit.confirmed"
    )
    expect(lines).toHaveBeenCalledWith(expect.anything(), "order_9")
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), ["v1"])
  })

  it("logs a failure at error level without its message and does not throw", async () => {
    const s = setup()
    lines.mockRejectedValueOnce(new TypeError("db down secret"))
    await s.run({ id: "order_3" })
    expect(s.logger.error).toHaveBeenCalledWith(
      "supplier-stock-release: order_3 not reconciled (TypeError); sweep job retries"
    )
    reconcile.mockRejectedValueOnce(undefined)
    await s.run({ id: "order_4" })
    expect(s.logger.error).toHaveBeenLastCalledWith(
      "supplier-stock-release: order_4 not reconciled (error); sweep job retries"
    )
  })
})
