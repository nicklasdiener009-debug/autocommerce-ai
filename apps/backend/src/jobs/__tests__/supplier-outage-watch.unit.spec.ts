const pipelineRegistered = jest.fn()
const runWatch = jest.fn()
const recordFailure = jest.fn()
const degrade = jest.fn()
const syncServices = jest.fn()
const registry = {
  listSuppliers: jest.fn(),
  getSupplier: jest.fn(),
}
jest.mock("../../lib/supplier/orchestrator/wiring", () => ({
  pipelineModulesRegistered: () => pipelineRegistered(),
  resolvePorts: () => ({ registry }),
}))
jest.mock("../../lib/supplier/orchestrator/lock", () => ({
  medusaLock: () => "lock",
}))
jest.mock("../../lib/supplier/sync", () => ({
  supplierSyncServices: (...a: unknown[]) => syncServices(...a),
}))
jest.mock("../../workflows/supplier-orders/steps", () => ({
  resolveExceptionPort: () => "exceptions",
}))
jest.mock("../../lib/alerts/medusa", () => ({
  recordJobFailure: (...a: unknown[]) => recordFailure(...a),
}))
jest.mock("../../lib/supplier/outage", () => ({
  outagePolicyFromEnv: () => "policy",
  runOutageWatch: (...a: unknown[]) => runWatch(...a),
}))

import job, {
  config,
  containerOutageWatchPorts,
} from "../supplier-outage-watch"

const logger = { info: jest.fn(), error: jest.fn() }
const container = { resolve: () => logger } as never

beforeEach(() => {
  jest.clearAllMocks()
  pipelineRegistered.mockReturnValue(true)
  syncServices.mockReturnValue({ stock: { degradeForOutage: degrade } })
})

describe("supplier outage watch job (B167-04)", () => {
  it("is scheduled every 5 minutes", () => {
    expect(config).toEqual({
      name: "ac-supplier-outage-watch",
      schedule: "*/5 * * * *",
    })
  })

  it("does nothing when the pipeline modules are not registered", async () => {
    pipelineRegistered.mockReturnValue(false)
    await job(container)
    expect(runWatch).not.toHaveBeenCalled()
  })

  it("logs a run that saw an outage or a failure, and stays quiet otherwise", async () => {
    runWatch.mockResolvedValueOnce({ in_outage: 1, failed: 0 })
    await job(container)
    expect(logger.info).toHaveBeenCalledTimes(1)
    runWatch.mockResolvedValueOnce({ in_outage: 0, failed: 1 })
    await job(container)
    expect(logger.info).toHaveBeenCalledTimes(2)
    runWatch.mockResolvedValueOnce({ in_outage: 0, failed: 0 })
    await job(container)
    expect(logger.info).toHaveBeenCalledTimes(2)
  })

  it("never throws: logs the code, records the job failure", async () => {
    runWatch.mockRejectedValueOnce(
      Object.assign(new Error("x"), { code: "E1" })
    )
    await job(container)
    expect(logger.error.mock.calls[0][0]).toContain("E1")
    runWatch.mockRejectedValueOnce(undefined)
    await job(container)
    expect(logger.error.mock.calls[1][0]).toContain("unknown")
    expect(recordFailure).toHaveBeenCalledTimes(2)
    expect(recordFailure).toHaveBeenCalledWith(
      container,
      "ac-supplier-outage-watch"
    )
  })

  it("real ports: active and failing suppliers, lock, stock service created once", async () => {
    registry.listSuppliers.mockResolvedValue(["s"])
    registry.getSupplier.mockResolvedValue("one")
    degrade.mockResolvedValue("done")
    const ports = containerOutageWatchPorts(container)
    expect(await ports.listSuppliers()).toEqual(["s"])
    expect(registry.listSuppliers).toHaveBeenCalledWith({
      status: ["active", "failing"],
    })
    expect(await ports.getSupplier("sup_1")).toBe("one")
    expect(ports.lock).toBe("lock")
    const guard = { beforeWrite: async () => undefined }
    await ports.degradeStock("sup_1", "p" as never, guard)
    await ports.degradeStock("sup_2", "p" as never, guard)
    expect(degrade).toHaveBeenCalledTimes(2)
    // the lease guard reaches the stock service (IR-W2-217 L1)
    expect(degrade).toHaveBeenCalledWith("sup_1", "p", guard)
    expect(syncServices).toHaveBeenCalledTimes(1)
    const deps = syncServices.mock.calls[0][1] as {
      suppliers: { getSupplier(id: string): unknown }
    }
    await deps.suppliers.getSupplier("sup_9")
    expect(registry.getSupplier).toHaveBeenCalledWith("sup_9")
  })
})
