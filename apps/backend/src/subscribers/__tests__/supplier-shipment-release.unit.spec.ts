const release = jest.fn()
jest.mock("../../lib/supplier-orders/release-shipped", () => ({
  releaseShippedReservations: (...a: unknown[]) => release(...a),
}))

import supplierShipmentRelease, { config } from "../supplier-shipment-release"

function setup() {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const container = { resolve: () => logger }
  const run = (data: Record<string, unknown>) =>
    supplierShipmentRelease({
      event: { name: "ac.shipment.updated", data },
      container,
    } as never)
  return { logger, run }
}

const ev = { store_id: "store_a", entity: { order_id: "order_1" } }

describe("supplier shipment release subscriber (B157-03)", () => {
  beforeEach(() => release.mockReset())

  it("listens to parcel updates and deliveries", () => {
    expect(config.event).toEqual([
      "ac.shipment.updated",
      "ac.shipment.delivered",
    ])
  })

  it("ignores events without order or store", async () => {
    const s = setup()
    await s.run({})
    await s.run({ store_id: "store_a", entity: {} })
    await s.run({ entity: { order_id: "order_1" } })
    expect(release).not.toHaveBeenCalled()
  })

  it("consumes for the named order and logs only a change (replay silent)", async () => {
    const s = setup()
    release.mockResolvedValueOnce([{ reservation_id: "r1" }])
    await s.run(ev)
    expect(release).toHaveBeenCalledWith(
      expect.anything(),
      "store_a",
      "order_1"
    )
    expect(s.logger.info).toHaveBeenCalledTimes(1)
    release.mockResolvedValueOnce([])
    await s.run(ev)
    expect(s.logger.info).toHaveBeenCalledTimes(1)
  })

  it("logs a failure without PII and rethrows for the bus retry", async () => {
    const s = setup()
    release.mockRejectedValueOnce(new TypeError("boom guest@example.test"))
    await expect(s.run(ev)).rejects.toThrow()
    const line = String(s.logger.error.mock.calls[0][0])
    expect(line).toContain("reservation.consume_failed")
    expect(line).not.toContain("example.test")
    release.mockRejectedValueOnce(undefined)
    await expect(s.run(ev)).rejects.toBeUndefined()
    expect(String(s.logger.error.mock.calls[1][0])).toContain("code=error")
  })
})
