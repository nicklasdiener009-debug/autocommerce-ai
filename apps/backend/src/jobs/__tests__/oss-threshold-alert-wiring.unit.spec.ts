const recordJobFailure = jest.fn()
jest.mock("../../lib/alerts/medusa", () => ({
  recordJobFailure: (...a: unknown[]) => recordJobFailure(...a),
}))

import { RecordingExceptionPort } from "../../lib/ops/exception-port"
import { EXCEPTION_PORT_KEY } from "../../lib/ops/exception-port"
import { INVOICING_MODULE } from "../../modules/invoicing"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"
import ossThresholdAlert, {
  OSS_ALERT_STORE_ID,
  config,
  containerOssAlertPorts,
} from "../oss-threshold-alert"

/** B178-09: the container wiring and the daily entry point (read-only). */
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
const doc = (order_id?: string) => ({
  series: "invoice",
  currency: "EUR",
  issued_at: "2027-03-01T00:00:00Z",
  order_id,
  document: { buyer: { country_code: "DE" }, net_minor: 100, lines: [] },
})

function container(over: {
  listForPeriod?: jest.Mock
  exc?: unknown
  stores?: { id: string }[]
}) {
  const exc = over.exc ?? new RecordingExceptionPort()
  const map: Record<string, unknown> = {
    logger,
    [EXCEPTION_PORT_KEY]: exc,
    [STORE_LAUNCH_MODULE]: {
      listStores: async () => over.stores ?? [{ id: "s1" }, { id: "s2" }],
    },
    [INVOICING_MODULE]: {
      listForPeriod: over.listForPeriod ?? jest.fn(async () => [doc()]),
    },
    [SUPPLIER_ORDER_MODULE]: {},
  }
  return { resolve: (k: string) => map[k] } as any
}

describe("containerOssAlertPorts", () => {
  it("reads the documents of every store for the period", async () => {
    const listForPeriod = jest.fn(async () => [doc()])
    const p = containerOssAlertPorts(container({ listForPeriod }))
    const from = new Date("2027-01-01T00:00:00Z")
    const to = new Date("2028-01-01T00:00:00Z")
    const docs = await p.listDocuments(from, to)
    expect(docs).toHaveLength(2)
    expect(listForPeriod).toHaveBeenCalledWith("s1", from, to)
    expect(listForPeriod).toHaveBeenCalledWith("s2", from, to)
  })

  it("finds a raised key on a later page and stops on a short page", async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({
      dedupe_key: `k${i}`,
    }))
    const list = jest
      .fn()
      .mockResolvedValueOnce({ exceptions: full })
      .mockResolvedValueOnce({ exceptions: [{ dedupe_key: "wanted" }] })
    const p = containerOssAlertPorts(container({ exc: { list } }))
    expect(await p.alreadyRaised("wanted")).toBe(true)
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenLastCalledWith({
      store_id: OSS_ALERT_STORE_ID,
      kind: "risk_review",
      limit: 200,
      offset: 200,
    })
  })

  it("is false when no page holds the key", async () => {
    const list = jest.fn(async () => ({ exceptions: [{ dedupe_key: "a" }] }))
    const p = containerOssAlertPorts(container({ exc: { list } }))
    expect(await p.alreadyRaised("b")).toBe(false)
  })
})

describe("ossThresholdAlert job", () => {
  const env = { ...process.env }
  beforeEach(() => {
    jest.clearAllMocks()
    process.env = { ...env, LEGAL_SELLER_COUNTRY: "NL" }
    delete process.env.OSS_YEAR_TIMEZONE
  })
  afterAll(() => {
    process.env = env
  })

  it("has a daily schedule", () => {
    expect(config.name).toBe("ac-oss-threshold-alert")
    expect(config.schedule).toMatch(/^\d+ \d+ \* \* \*$/)
  })

  it("logs the run and records no failure", async () => {
    const exc = Object.assign(new RecordingExceptionPort(), {
      list: async () => ({ exceptions: [] }),
    })
    await ossThresholdAlert(container({ exc }))
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(logger.error).not.toHaveBeenCalled()
    expect(recordJobFailure).not.toHaveBeenCalled()
  })

  it("uses OSS_YEAR_TIMEZONE when set", async () => {
    process.env.OSS_YEAR_TIMEZONE = "Europe/Berlin"
    const exc = Object.assign(new RecordingExceptionPort(), {
      list: async () => ({ exceptions: [] }),
    })
    await ossThresholdAlert(container({ exc }))
    expect(logger.info).toHaveBeenCalledTimes(1)
  })

  it("a non-EU seller country is logged by name and recorded as a failure", async () => {
    process.env.LEGAL_SELLER_COUNTRY = "US"
    await ossThresholdAlert(container({}))
    expect(logger.error.mock.calls[0][0]).toContain("seller_country_not_eu")
    expect(recordJobFailure).toHaveBeenCalledWith(
      expect.anything(),
      "ac-oss-threshold-alert"
    )
  })

  it("an unset seller country fails by name, never silently", async () => {
    delete process.env.LEGAL_SELLER_COUNTRY
    await ossThresholdAlert(container({}))
    expect(logger.error.mock.calls[0][0]).toContain("seller_country_not_eu")
    expect(recordJobFailure).toHaveBeenCalledTimes(1)
  })

  it("keeps an error code, and says unknown otherwise", async () => {
    const coded = jest.fn(async () => {
      throw Object.assign(new Error("x"), { code: "E_DB" })
    })
    await ossThresholdAlert(container({ listForPeriod: coded }))
    expect(logger.error.mock.calls[0][0]).toContain("E_DB")
    const plain = jest.fn(async () => {
      throw new Error("boom")
    })
    await ossThresholdAlert(container({ listForPeriod: plain }))
    expect(logger.error.mock.calls[1][0]).toContain("unknown")
    expect(logger.error.mock.calls[1][0]).not.toContain("boom")
    expect(recordJobFailure).toHaveBeenCalledTimes(2)
  })
})
