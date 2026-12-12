const runAlertPass = jest.fn()
const recordJobFailure = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  runAlertPass: (...a: unknown[]) => runAlertPass(...a),
  recordJobFailure: (...a: unknown[]) => recordJobFailure(...a),
}))
const runDueDispatches = jest.fn()
jest.mock("../../modules/notifications/dispatch", () => ({
  runDueDispatches: (...a: unknown[]) => runDueDispatches(...a),
}))
jest.mock("../../modules/notifications/container", () => ({
  dispatchDeps: (c: unknown) => ({ deps_of: c }),
}))
const runStripeSync = jest.fn()
jest.mock("../../lib/analytics/stripe", () => ({
  runStripeSync: (...a: unknown[]) => runStripeSync(...a),
}))
const runStockAlerts = jest.fn()
jest.mock("../../lib/stock-alerts/run", () => ({
  runStockAlerts: (...a: unknown[]) => runStockAlerts(...a),
}))
jest.mock("../../lib/stock-alerts/medusa", () => ({
  containerStockAlertPorts: () => ({ ports: true }),
}))

import acAlerts, { config as alertsConfig } from "../ac-alerts"
import notificationRetries, {
  config as retriesConfig,
} from "../notification-retries"
import measurementStripeSync from "../measurement-stripe-sync"
import supplierStockAlerts, {
  config as stockConfig,
} from "../supplier-stock-alerts"
import supportIntakeSweep, {
  STALE_NEW_MS,
  SWEEP_BATCH,
  config as sweepConfig,
} from "../support-intake-sweep"

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
const escalate = jest.fn()
const exceptionPort = { open: jest.fn() }
const container = {
  resolve: (k: string) =>
    k === "logger"
      ? logger
      : k === "support"
        ? { escalateStaleNewCases: escalate }
        : exceptionPort,
} as never

const withEnv = async (
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>
) => {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k]
    if (vars[k] === undefined) delete process.env[k]
    else process.env[k] = vars[k]
  }
  try {
    await fn()
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

beforeEach(() => jest.clearAllMocks())

describe("ac-alerts job", () => {
  it("runs every five minutes under its name", () =>
    expect(alertsConfig).toEqual({
      name: "ac-alerts",
      schedule: "*/5 * * * *",
    }))
  it("runs one alert pass with the container", async () => {
    await acAlerts(container)
    expect(runAlertPass).toHaveBeenCalledWith(container)
    expect(recordJobFailure).not.toHaveBeenCalled()
  })
  it("never throws: logs the error code only and records the job failure", async () => {
    runAlertPass.mockRejectedValueOnce(
      Object.assign(new Error("secret@example.test"), { code: "ECONN" })
    )
    await expect(acAlerts(container)).resolves.toBeUndefined()
    const line = logger.error.mock.calls[0][0] as string
    expect(line).toContain("ECONN")
    expect(line).not.toContain("secret@example.test")
    expect(recordJobFailure).toHaveBeenCalledWith(container, "ac-alerts")
  })
  it("logs code unknown when the failure carries no code", async () => {
    runAlertPass.mockRejectedValueOnce("boom")
    await acAlerts(container)
    expect(logger.error.mock.calls[0][0]).toContain("unknown")
  })
})

describe("notification-retries job", () => {
  it("runs every minute", () =>
    expect(retriesConfig).toEqual({
      name: "ac-notification-retries",
      schedule: "* * * * *",
    }))
  it("runs due dispatches with the container's dependencies", async () => {
    await notificationRetries(container)
    expect(runDueDispatches).toHaveBeenCalledWith({ deps_of: container })
  })
  it("records the failure, logs the code only and rethrows", async () => {
    const err = Object.assign(new Error("secret@example.test"), {
      code: "E_X",
    })
    runDueDispatches.mockRejectedValueOnce(err)
    await expect(notificationRetries(container)).rejects.toBe(err)
    expect(logger.error).toHaveBeenCalledWith(
      "job.failed ac-notification-retries E_X"
    )
    expect(recordJobFailure).toHaveBeenCalledWith(
      container,
      "ac-notification-retries"
    )
  })
  it("logs unknown when the error has no code", async () => {
    runDueDispatches.mockRejectedValueOnce(new Error("x"))
    await expect(notificationRetries(container)).rejects.toThrow("x")
    expect(logger.error).toHaveBeenCalledWith(
      "job.failed ac-notification-retries unknown"
    )
  })
})

describe("measurement-stripe-sync job failure path", () => {
  it("records the failure, logs the code only and rethrows", async () => {
    const err = Object.assign(new Error("x"), { code: "E_S" })
    runStripeSync.mockRejectedValueOnce(err)
    await expect(measurementStripeSync(container)).rejects.toBe(err)
    expect(logger.error).toHaveBeenCalledWith(
      "job.failed ac-measurement-stripe-sync E_S"
    )
    expect(recordJobFailure).toHaveBeenCalledWith(
      container,
      "ac-measurement-stripe-sync"
    )
  })
  it("logs unknown when the error has no code", async () => {
    runStripeSync.mockRejectedValueOnce(new Error("x"))
    await expect(measurementStripeSync(container)).rejects.toThrow("x")
    expect(logger.error).toHaveBeenCalledWith(
      "job.failed ac-measurement-stripe-sync unknown"
    )
  })
})

describe("supplier-stock-alerts job", () => {
  it("runs hourly at minute 23", () =>
    expect(stockConfig).toEqual({
      name: "ac-supplier-stock-alerts",
      schedule: "23 * * * *",
    }))
  it("does nothing while the switch is off", async () => {
    await withEnv({ SUPPLIER_STOCK_ALERTS_ENABLED: undefined }, async () => {
      await supplierStockAlerts(container)
    })
    expect(runStockAlerts).not.toHaveBeenCalled()
  })
  it("when on: runs the alerts with the exception port and logs the result", async () => {
    runStockAlerts.mockResolvedValueOnce({ opened: 2 })
    await withEnv({ SUPPLIER_STOCK_ALERTS_ENABLED: "true" }, async () => {
      await supplierStockAlerts(container)
    })
    expect(runStockAlerts).toHaveBeenCalledWith(
      { ports: true },
      exceptionPort,
      expect.any(Object)
    )
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("stock_alerts.run")
    )
    expect(recordJobFailure).not.toHaveBeenCalled()
  })
  it("never throws: logs the code only and records the failure", async () => {
    runStockAlerts.mockRejectedValueOnce(
      Object.assign(new Error("secret@example.test"), { code: "E_STOCK" })
    )
    await withEnv({ SUPPLIER_STOCK_ALERTS_ENABLED: "1" }, async () => {
      await expect(supplierStockAlerts(container)).resolves.toBeUndefined()
    })
    const line = logger.error.mock.calls[0][0] as string
    expect(line).toContain("E_STOCK")
    expect(line).not.toContain("secret@example.test")
    expect(recordJobFailure).toHaveBeenCalledWith(
      container,
      "ac-supplier-stock-alerts"
    )
  })
  it("logs code unknown for a failure without a code", async () => {
    runStockAlerts.mockRejectedValueOnce("boom")
    await withEnv({ SUPPLIER_STOCK_ALERTS_ENABLED: "true" }, async () => {
      await supplierStockAlerts(container)
    })
    expect(logger.error.mock.calls[0][0]).toContain("unknown")
  })
})

describe("support-intake-sweep job", () => {
  it("runs every five minutes", () =>
    expect(sweepConfig).toEqual({
      name: "ac-support-intake-sweep",
      schedule: "*/5 * * * *",
    }))
  it("does nothing unless SUPPORT_INTAKE_SWEEP is on", async () => {
    await withEnv({ SUPPORT_INTAKE_SWEEP: "off" }, async () => {
      await supportIntakeSweep(container)
    })
    expect(escalate).not.toHaveBeenCalled()
  })
  it("when on: escalates stale new cases as the system actor and logs the count", async () => {
    escalate.mockResolvedValueOnce(3)
    await withEnv({ SUPPORT_INTAKE_SWEEP: "on" }, async () => {
      await supportIntakeSweep(container)
    })
    expect(escalate).toHaveBeenCalledWith(STALE_NEW_MS, SWEEP_BATCH, {
      type: "system",
      id: "support_intake_sweep",
    })
    expect(STALE_NEW_MS).toBe(300000)
    expect(logger.info).toHaveBeenCalledWith(
      "support.intake_sweep escalated=3"
    )
  })
  it("stays silent when nothing was escalated", async () => {
    escalate.mockResolvedValueOnce(0)
    await withEnv({ SUPPORT_INTAKE_SWEEP: "on" }, async () => {
      await supportIntakeSweep(container)
    })
    expect(logger.info).not.toHaveBeenCalled()
  })
  it("never throws: warns with the error name only", async () => {
    escalate.mockRejectedValueOnce(new RangeError("secret@example.test"))
    await withEnv({ SUPPORT_INTAKE_SWEEP: "on" }, async () => {
      await expect(supportIntakeSweep(container)).resolves.toBeUndefined()
    })
    expect(logger.warn).toHaveBeenCalledWith(
      "support.intake_sweep_failed error=RangeError"
    )
  })
  it("warns error=unknown for a non-Error rejection", async () => {
    escalate.mockRejectedValueOnce("boom")
    await withEnv({ SUPPORT_INTAKE_SWEEP: "on" }, async () => {
      await supportIntakeSweep(container)
    })
    expect(logger.warn).toHaveBeenCalledWith(
      "support.intake_sweep_failed error=unknown"
    )
  })
})
