const tick = jest.fn()
const logger = { info: jest.fn(), warn: jest.fn() }
jest.mock("../../lib/supplier/orchestrator/run", () => ({
  containerDeps: () => ({ logger }),
}))
jest.mock("../../lib/supplier/orchestrator/schedule", () => ({
  schedulerTick: (...a: unknown[]) => tick(...a),
}))

import supplierSyncScheduler, { config } from "../supplier-sync-scheduler"
import { PipelineNotWiredError } from "../../lib/supplier/orchestrator/ports"

/** The scheduled job wrapper (supplier-pipeline.md section 11). */
describe("supplier-sync-scheduler job", () => {
  beforeEach(() => {
    tick.mockReset()
    logger.info.mockReset()
    logger.warn.mockReset()
  })

  it("runs every 5 minutes under its own name", () => {
    expect(config).toEqual({
      name: "ac-supplier-sync-scheduler",
      schedule: "*/5 * * * *",
    })
  })

  it("logs counts when something happened, stays quiet otherwise", async () => {
    tick.mockResolvedValueOnce({ abandoned: 1, started: [{}] })
    await supplierSyncScheduler({} as any)
    expect(logger.info).toHaveBeenCalledWith("supplier_sync.tick", {
      abandoned: 1,
      started: 1,
    })
    tick.mockResolvedValueOnce({ abandoned: 0, started: [] })
    await supplierSyncScheduler({} as any)
    expect(logger.info).toHaveBeenCalledTimes(1)
  })

  it("does nothing while the pipeline is not wired, and logs other failures by error name only", async () => {
    tick.mockRejectedValueOnce(new PipelineNotWiredError("registry"))
    await supplierSyncScheduler({} as any)
    expect(logger.warn).not.toHaveBeenCalled()
    tick.mockRejectedValueOnce(new TypeError("details must not be logged"))
    await supplierSyncScheduler({} as any)
    tick.mockRejectedValueOnce("odd")
    await supplierSyncScheduler({} as any)
    expect(logger.warn.mock.calls).toEqual([
      ["supplier_sync.tick_failed", { error: "TypeError" }],
      ["supplier_sync.tick_failed", { error: "unknown" }],
    ])
  })
})
