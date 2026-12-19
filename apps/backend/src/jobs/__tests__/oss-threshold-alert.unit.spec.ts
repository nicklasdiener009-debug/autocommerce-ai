import type { ThresholdDocument } from "../../lib/invoicing/oss-threshold"
import { RecordingExceptionPort } from "../../lib/ops/exception-port"
import {
  runOssThresholdAlert,
  type OssAlertPorts,
} from "../oss-threshold-alert"

/** B165-10: one alert per level per calendar year, read-only on invoices. */
const inv = (net: number, issued_at: string): ThresholdDocument => ({
  series: "invoice",
  currency: "EUR",
  issued_at,
  document: { buyer: { country_code: "DE" }, net_minor: net },
})

function ports(docs: ThresholdDocument[], exc: RecordingExceptionPort) {
  const calls: [Date, Date][] = []
  // "ever raised" includes closed exceptions: model it as a history set
  const history = new Set<string>()
  const p: OssAlertPorts = {
    listDocuments: async (from, to) => {
      calls.push([from, to])
      return docs
    },
    alreadyRaised: async (k) =>
      history.has(k) || exc.opened.some((e) => e.dedupe_key === k),
  }
  return { p, calls, history }
}
const now = new Date("2027-06-15T00:00:00Z")
const opts = { sellerCountry: "NL", scheme: null, now }

describe("oss threshold alert job", () => {
  it("reads last and this calendar year and opens nothing when ok", async () => {
    const exc = new RecordingExceptionPort()
    const { p, calls } = ports([inv(100, "2027-01-05T00:00:00Z")], exc)
    const r = await runOssThresholdAlert(p, exc, opts)
    expect(calls[0][0].toISOString()).toBe("2026-01-01T00:00:00.000Z")
    expect(calls[0][1].toISOString()).toBe("2028-01-01T00:00:00.000Z")
    expect(r.level).toBe("ok")
    expect(exc.opened).toHaveLength(0)
  })

  it("warn80 opens one medium exception, then stays quiet", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([inv(800_000, "2027-02-01T00:00:00Z")], exc)
    const a = await runOssThresholdAlert(p, exc, opts)
    const b = await runOssThresholdAlert(p, exc, opts)
    expect(a.opened).toBe(1)
    expect(b.opened).toBe(0)
    expect(exc.opened).toHaveLength(1)
    const e = exc.opened[0]
    expect(e.store_id).toBe("global")
    expect(e.severity).toBe("medium")
    expect(e.reason_code).toBe("oss_threshold_warn80")
    expect(e.dedupe_key).toBe("oss_threshold:2027:warn80")
    expect(e.evidence.cross_border_net_minor).toBe("800000")
  })

  it("a closed alert of the same level and year is not reopened", async () => {
    const exc = new RecordingExceptionPort()
    const { p, history } = ports([inv(900_000, "2027-02-01T00:00:00Z")], exc)
    history.add("oss_threshold:2027:warn80")
    const r = await runOssThresholdAlert(p, exc, opts)
    expect(r.opened).toBe(0)
    expect(exc.opened).toHaveLength(0)
  })

  it("over opens a high exception even after warn80", async () => {
    const exc = new RecordingExceptionPort()
    const docs = [inv(800_000, "2027-02-01T00:00:00Z")]
    const { p } = ports(docs, exc)
    await runOssThresholdAlert(p, exc, opts)
    docs.push(inv(200_001, "2027-03-01T00:00:00Z"))
    await runOssThresholdAlert(p, exc, opts)
    expect(exc.opened.map((e) => [e.reason_code, e.severity])).toEqual([
      ["oss_threshold_warn80", "medium"],
      ["oss_threshold_over", "high"],
    ])
    expect(exc.opened[1].recommended_action).toBe("register_oss_union_now")
  })

  it("previous year over alerts in the new year", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([inv(1_000_001, "2026-12-31T23:59:59Z")], exc)
    const r = await runOssThresholdAlert(p, exc, {
      ...opts,
      now: new Date("2027-01-01T00:00:00Z"),
    })
    expect(r.level).toBe("over")
    expect(exc.opened[0].dedupe_key).toBe("oss_threshold:2027:over")
  })

  it("with OSS Union registration the alert is informational (low)", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([inv(2_000_000, "2027-02-01T00:00:00Z")], exc)
    await runOssThresholdAlert(p, exc, { ...opts, scheme: "oss_union" })
    expect(exc.opened[0].severity).toBe("low")
    expect(exc.opened[0].evidence.informational).toBe(true)
    expect(exc.opened[0].recommended_action).toBe("none_oss_union_registered")
  })

  it("a non-EU seller country fails loudly instead of alerting nothing", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([], exc)
    await expect(
      runOssThresholdAlert(p, exc, { ...opts, sellerCountry: "" })
    ).rejects.toThrow("seller_country_not_eu")
  })
})
