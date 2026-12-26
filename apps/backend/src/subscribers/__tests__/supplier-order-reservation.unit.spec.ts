const release = jest.fn()
const reReserve = jest.fn()
jest.mock("../../lib/supplier-orders/release-cancelled", () => ({
  releaseSupplierCancelledReservations: (...a: unknown[]) => release(...a),
  reReserveRoutedLines: (...a: unknown[]) => reReserve(...a),
}))

import cancelledRelease, {
  config as cancelledConfig,
} from "../supplier-order-cancelled-release"
import createdReserve, {
  config as createdConfig,
} from "../supplier-order-created-reserve"

function setup(handler: (args: never) => Promise<void>) {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const container = { resolve: () => logger }
  const run = (data: Record<string, unknown>) =>
    handler({ event: { name: "x", data }, container } as never)
  return { logger, run }
}

describe("supplier order reservation subscribers (B156-01, IR-W2-172 M1)", () => {
  beforeEach(() => {
    release.mockReset()
    reReserve.mockReset()
  })

  it("listen to supplier order cancel and create", () => {
    expect(cancelledConfig.event).toBe("ac.supplier_order.cancelled")
    expect(createdConfig.event).toBe("ac.supplier_order.created")
  })

  describe("cancelled: release", () => {
    const ev = { store_id: "store_a", entity: { order_id: "order_1" } }

    it("ignores events without order or store", async () => {
      const s = setup(cancelledRelease)
      await s.run({})
      await s.run({ store_id: "store_a", entity: {} })
      await s.run({ entity: { order_id: "order_1" } })
      expect(release).not.toHaveBeenCalled()
    })

    it("releases for the named order and logs only a change", async () => {
      const s = setup(cancelledRelease)
      release.mockResolvedValueOnce([{ line_id: "l1" }])
      await s.run(ev)
      expect(release).toHaveBeenCalledWith(
        expect.anything(),
        "store_a",
        "order_1"
      )
      expect(String(s.logger.info.mock.calls[0][0])).toContain(
        "reservation.released_after_cancel"
      )
      release.mockResolvedValueOnce([])
      await s.run(ev)
      expect(s.logger.info).toHaveBeenCalledTimes(1)
    })

    it("logs a failure without PII and rethrows for the bus retry", async () => {
      const s = setup(cancelledRelease)
      release.mockRejectedValueOnce(new TypeError("boom guest@example.test"))
      await expect(s.run(ev)).rejects.toThrow()
      const line = String(s.logger.error.mock.calls[0][0])
      expect(line).toContain("reservation.release_failed")
      expect(line).toContain("code=TypeError")
      expect(line).not.toContain("example.test")
      release.mockRejectedValueOnce(undefined)
      await expect(s.run(ev)).rejects.toBeUndefined()
      expect(String(s.logger.error.mock.calls[1][0])).toContain("code=error")
    })
  })

  describe("created: re-reserve", () => {
    const ev = { store_id: "store_a", entity: { supplier_order_id: "so_1" } }

    it("ignores events without supplier order or store", async () => {
      const s = setup(createdReserve)
      await s.run({})
      await s.run({ store_id: "store_a", entity: {} })
      await s.run({ entity: { supplier_order_id: "so_1" } })
      expect(reReserve).not.toHaveBeenCalled()
    })

    it("re-reserves for the named supplier order and logs only a change", async () => {
      const s = setup(createdReserve)
      reReserve.mockResolvedValueOnce([{ line_id: "l1" }])
      await s.run(ev)
      expect(reReserve).toHaveBeenCalledWith(
        expect.anything(),
        "store_a",
        "so_1"
      )
      expect(String(s.logger.info.mock.calls[0][0])).toContain(
        "reservation.restored_on_reroute"
      )
      reReserve.mockResolvedValueOnce([])
      await s.run(ev)
      expect(s.logger.info).toHaveBeenCalledTimes(1)
    })

    it("logs a failure without PII and rethrows for the bus retry", async () => {
      const s = setup(createdReserve)
      reReserve.mockRejectedValueOnce(new RangeError("x guest@example.test"))
      await expect(s.run(ev)).rejects.toThrow()
      const line = String(s.logger.error.mock.calls[0][0])
      expect(line).toContain("reservation.restore_failed")
      expect(line).toContain("code=RangeError")
      expect(line).not.toContain("example.test")
      reReserve.mockRejectedValueOnce(undefined)
      await expect(s.run(ev)).rejects.toBeUndefined()
      expect(String(s.logger.error.mock.calls[1][0])).toContain("code=error")
    })
  })
})
