const cycles = jest.fn()
const reports = jest.fn()
const enabled = jest.fn()
jest.mock("../../workflows/commerce-ceo/schedule", () => ({
  runScheduledCycles: (...a: unknown[]) => cycles(...a),
  runScheduledReports: (...a: unknown[]) => reports(...a),
  scheduleEnabled: () => enabled(),
}))

import cycleJob, { config as cycleConfig } from "../commerce-ceo-cycles"
import reportJob, { config as reportConfig } from "../commerce-ceo-reports"

const logger = { warn: jest.fn(), error: jest.fn() }
const container = { resolve: () => logger } as never

/** Commerce CEO job wrappers (commerce-operations.md 6.8, AG-011-02). */
describe.each([
  [
    "cycles",
    cycleJob,
    cycleConfig,
    cycles,
    "ac-commerce-ceo-cycles",
    "*/30 * * * *",
  ],
  [
    "reports",
    reportJob,
    reportConfig,
    reports,
    "ac-commerce-ceo-reports",
    "15 0 * * *",
  ],
] as const)(
  "commerce CEO %s job",
  (name, job, config, fn, jobName, schedule) => {
    beforeEach(() => {
      fn.mockReset()
      enabled.mockReset()
      logger.warn.mockReset()
      logger.error.mockReset()
    })

    it("has its own name and schedule", () => {
      expect(config).toEqual({ name: jobName, schedule })
    })

    it("does nothing while the schedule is off", async () => {
      enabled.mockReturnValue(false)
      await job(container)
      expect(fn).not.toHaveBeenCalled()
    })

    it("stays quiet on success, warns with counts on partial failure, logs errors by name", async () => {
      enabled.mockReturnValue(true)
      fn.mockResolvedValueOnce({ stores: 1, ok: 1, failed: [] })
      await job(container)
      expect(logger.warn).not.toHaveBeenCalled()
      fn.mockResolvedValueOnce({ stores: 2, ok: 1, failed: ["x"] })
      await job(container)
      expect(logger.warn.mock.calls[0][0]).toContain(`${name}.partial`)
      fn.mockRejectedValueOnce(new TypeError("details stay out of logs"))
      await job(container)
      fn.mockRejectedValueOnce("odd")
      await job(container)
      expect(logger.error.mock.calls[0][0]).toContain("TypeError")
      expect(logger.error.mock.calls[0][0]).not.toContain("details")
      expect(logger.error.mock.calls[1][0]).toContain("unknown")
    })
  }
)
