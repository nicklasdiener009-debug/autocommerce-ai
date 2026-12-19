import { EventEmitter } from "node:events"

const reconcile = jest.fn()
const restore = jest.fn()
const lines = jest.fn()
jest.mock("../../../lib/supplier/sync/medusa", () => ({
  reconcileReleasedStock: (...a: unknown[]) => reconcile(...a),
  restoreReservedFloor: (...a: unknown[]) => restore(...a),
  orderLines: (...a: unknown[]) => lines(...a),
}))

import { preReleaseCancelStock } from "../stock-release-cancel"

/** A response that `stream.finished` accepts and that can be ended. */
function response(status: number) {
  const res: any = new EventEmitter()
  res.statusCode = status
  res.writable = true
  res.end = () => {
    res.writableFinished = true
    res.writableEnded = true
    res.emit("finish")
  }
  return res
}

function call(
  status: number,
  params: Record<string, unknown> = { id: "order_1" }
) {
  const logger = { warn: jest.fn() }
  const req: any = { params, scope: { resolve: () => logger } }
  const res = response(status)
  const next = jest.fn()
  return preReleaseCancelStock(req, res, next).then(() => ({
    res,
    next,
    logger,
  }))
}

const flush = () => new Promise((r) => setImmediate(r))

describe("B135-08 M1: stock lowered before the cancel releases reservations", () => {
  beforeEach(() => {
    reconcile.mockReset().mockResolvedValue(["v1"])
    restore.mockReset().mockResolvedValue([])
    lines.mockReset().mockResolvedValue({
      variantIds: ["v1", "v2"],
      lineItemIds: ["li_1", "li_2"],
    })
  })

  it("lowers with the order's own reservations left out, then continues", async () => {
    const { next, res } = await call(200)
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), ["v1", "v2"], {
      releasing: ["li_1", "li_2"],
    })
    expect(next).toHaveBeenCalledTimes(1)
    res.end()
    await flush()
    expect(restore).not.toHaveBeenCalled()
  })

  it("a refused cancel (4xx) restores the reserved floor", async () => {
    const { res } = await call(409)
    res.end()
    await flush()
    expect(restore).toHaveBeenCalledWith(expect.anything(), ["v1", "v2"])
  })

  it("a failure is logged by name and the cancel still continues", async () => {
    reconcile.mockRejectedValueOnce(new TypeError("lock timeout secret"))
    const { next, logger, res } = await call(200)
    expect(next).toHaveBeenCalledTimes(1)
    const line = logger.warn.mock.calls.flat().join("\n")
    expect(line).toContain("stock_release.pre_cancel_failed")
    expect(line).toContain("TypeError")
    expect(line).not.toContain("secret")
    res.end()
    await flush()
  })

  it("passes through without an order id", async () => {
    const { next } = await call(200, {})
    expect(next).toHaveBeenCalledTimes(1)
    expect(lines).not.toHaveBeenCalled()
  })
})
