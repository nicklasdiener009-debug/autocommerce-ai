const reconcile = jest.fn()
const ids = jest.fn()
const recordJobFailure = jest.fn()
jest.mock("../../lib/supplier/sync/medusa", () => ({
  reconcileReleasedStock: (...a: unknown[]) => reconcile(...a),
  supplierOfferVariantIds: (...a: unknown[]) => ids(...a),
}))
jest.mock("../../lib/alerts/medusa", () => ({
  recordJobFailure: (...a: unknown[]) => recordJobFailure(...a),
}))

import sweep, { config, SWEEP_BATCH } from "../supplier-stock-release-sweep"

const logger = { info: jest.fn(), error: jest.fn() }
const container = { resolve: () => logger } as never

describe("B135-08 M2: supplier stock release sweep job", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    reconcile.mockReset()
    ids.mockReset()
  })

  it("is scheduled often enough to be the retry", () => {
    expect(config.name).toBe("ac-supplier-stock-release-sweep")
    expect(config.schedule).toBe("*/10 * * * *")
  })

  it("reconciles every supplier variant in batches", async () => {
    const all = Array.from({ length: SWEEP_BATCH + 5 }, (_, i) => `v${i}`)
    ids.mockResolvedValue(all)
    reconcile.mockResolvedValueOnce(["v1"]).mockResolvedValueOnce([])
    expect(await sweep(container)).toEqual({ lowered: 1, failed: 0 })
    expect(reconcile).toHaveBeenCalledTimes(2)
    expect(reconcile.mock.calls[0][1]).toHaveLength(SWEEP_BATCH)
    expect(reconcile.mock.calls[1][1]).toHaveLength(5)
    expect(recordJobFailure).not.toHaveBeenCalled()
  })

  it("a failed batch does not stop the others and records a job failure", async () => {
    ids.mockResolvedValue(
      Array.from({ length: SWEEP_BATCH * 2 }, (_, i) => `v${i}`)
    )
    reconcile
      .mockRejectedValueOnce(new TypeError("db"))
      .mockResolvedValueOnce(["v300"])
    expect(await sweep(container)).toEqual({ lowered: 1, failed: 1 })
    expect(recordJobFailure).toHaveBeenCalledWith(
      container,
      "ac-supplier-stock-release-sweep"
    )
  })

  it("never throws when the offer list cannot be read", async () => {
    ids.mockRejectedValue(new Error("down"))
    expect(await sweep(container)).toEqual({ lowered: 0, failed: 1 })
    expect(recordJobFailure).toHaveBeenCalledTimes(1)
  })

  it("logs a non-Error rejection with a generic code", async () => {
    logger.error.mockClear()
    ids.mockResolvedValueOnce(["v1"])
    reconcile.mockRejectedValueOnce(undefined)
    expect(await sweep(container)).toEqual({ lowered: 0, failed: 1 })
    ids.mockRejectedValueOnce(undefined)
    expect(await sweep(container)).toEqual({ lowered: 0, failed: 1 })
    const lines = logger.error.mock.calls.map((c) => String(c[0]))
    expect(lines).toEqual([
      expect.stringContaining("batch_failed code=error"),
      expect.stringContaining("stock_release_sweep.failed code=error"),
    ])
  })
})
