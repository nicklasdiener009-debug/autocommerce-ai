import sweep, { config, STALE_NEW_MS, SWEEP_BATCH } from "../support-intake-sweep"

const logger = { info: jest.fn(), warn: jest.fn() }
const support = { escalateStaleNewCases: jest.fn() }
const container = {
  resolve: (k: string) => (k === "logger" ? logger : support),
} as never
const saved = process.env.SUPPORT_INTAKE_SWEEP

beforeEach(() => {
  jest.resetAllMocks()
  process.env.SUPPORT_INTAKE_SWEEP = "on"
})
afterAll(() => {
  if (saved === undefined) delete process.env.SUPPORT_INTAKE_SWEEP
  else process.env.SUPPORT_INTAKE_SWEEP = saved
})

describe("support intake sweep job", () => {
  it.each([undefined, "", "off", "ON", "true", "1"])(
    "does nothing unless SUPPORT_INTAKE_SWEEP is exactly `on` (%p)",
    async (v) => {
      if (v === undefined) delete process.env.SUPPORT_INTAKE_SWEEP
      else process.env.SUPPORT_INTAKE_SWEEP = v
      await sweep(container)
      expect(support.escalateStaleNewCases).not.toHaveBeenCalled()
      expect(logger.info).not.toHaveBeenCalled()
    }
  )

  it("escalates cases new for 5 minutes, at most 100, as the system actor", async () => {
    support.escalateStaleNewCases.mockResolvedValue(0)
    await sweep(container)
    expect(STALE_NEW_MS).toBe(300_000)
    expect(SWEEP_BATCH).toBe(100)
    expect(support.escalateStaleNewCases).toHaveBeenCalledWith(300_000, 100, {
      type: "system",
      id: "support_intake_sweep",
    })
  })

  it("logs the count only when something was escalated", async () => {
    support.escalateStaleNewCases.mockResolvedValueOnce(0)
    await sweep(container)
    expect(logger.info).not.toHaveBeenCalled()
    support.escalateStaleNewCases.mockResolvedValueOnce(3)
    await sweep(container)
    expect(logger.info).toHaveBeenCalledWith("support.intake_sweep escalated=3")
  })

  it("a failing sweep warns with the error name only (no message, no PII) and does not throw", async () => {
    const e = new Error("case of jan@voorbeeld.nl failed")
    e.name = "DriverError"
    support.escalateStaleNewCases.mockRejectedValue(e)
    await expect(sweep(container)).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      "support.intake_sweep_failed error=DriverError"
    )
    support.escalateStaleNewCases.mockRejectedValue("a string")
    await sweep(container)
    expect(logger.warn).toHaveBeenLastCalledWith(
      "support.intake_sweep_failed error=unknown"
    )
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("voorbeeld")
  })

  it("runs every five minutes", () => {
    expect(config).toEqual({
      name: "ac-support-intake-sweep",
      schedule: "*/5 * * * *",
    })
  })
})
