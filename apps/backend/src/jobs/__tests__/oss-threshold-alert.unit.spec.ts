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
    expect(calls[0][0].toISOString()).toBe("2025-12-31T00:00:00.000Z")
    expect(calls[0][1].toISOString()).toBe("2028-01-02T00:00:00.000Z")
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

describe("oss dispatch country (B170-05)", () => {
  const withDispatch = (
    net: number,
    buyer: string,
    dispatch?: (string | null)[]
  ): ThresholdDocument => ({
    ...inv(net, "2027-03-01T00:00:00Z"),
    document: { buyer: { country_code: buyer }, net_minor: net },
    ...(dispatch ? { dispatch_countries: dispatch } : {}),
  })

  it("supplier in the seller's country with seller transport counts as before", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(500_000, "DE", ["NL"])], exc)
    const r = await runOssThresholdAlert(p, exc, {
      ...opts,
      transport: "seller",
    })
    expect(r.cross_border_net_minor).toBe("500000")
    expect(r.other_dispatch_countries).toEqual([])
    expect(exc.opened).toHaveLength(0)
  })

  it("dispatch X to buyer in X: domestic in X, foreign registration, level over", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(10_000, "DE", ["DE"])], exc)
    const r = await runOssThresholdAlert(p, exc, opts)
    expect(r.cross_border_net_minor).toBe("0")
    expect(r.level).toBe("over")
    const keys = exc.opened.map((e) => e.dedupe_key).sort()
    expect(keys).toEqual([
      "foreign_vat_registration_needed:2027:DE",
      "oss_dispatch_other_ms:2027:DE",
      "oss_threshold:2027:over",
    ])
    expect(exc.opened.every((e) => e.severity === "high")).toBe(true)
  })

  it("dispatch X to buyer in Y: not counted, high exception for X only", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(10_000, "BE", ["DE"])], exc)
    const r = await runOssThresholdAlert(p, exc, opts)
    expect(r.foreign_vat_countries).toEqual([])
    expect(r.other_dispatch_countries).toEqual(["DE"])
    expect(r.cross_border_net_minor).toBe("0")
    expect(r.level).toBe("over")
    expect(exc.opened.map((e) => e.dedupe_key)).toContain(
      "oss_dispatch_other_ms:2027:DE"
    )
  })

  it("a mixed order is not counted and is reported", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(900_000, "BE", ["NL", "FR"])], exc)
    const r = await runOssThresholdAlert(p, exc, {
      ...opts,
      transport: "seller",
    })
    expect(r.cross_border_net_minor).toBe("0")
    expect(r.other_dispatch_countries).toEqual(["FR"])
    expect(r.level).toBe("over")
  })

  it("an unknown supplier country is reported as unknown", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(100, "BE", [null])], exc)
    const r = await runOssThresholdAlert(p, exc, opts)
    expect(r.other_dispatch_countries).toEqual(["unknown"])
    expect(
      exc.opened.find((e) => e.reason_code === "oss_dispatch_other_ms")
        ?.recommended_action
    ).toBe("set_supplier_dispatch_countries")
  })

  it("opens each dispatch exception once per year and country", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([withDispatch(100, "BE", ["DE"])], exc)
    await runOssThresholdAlert(p, exc, opts)
    const n = exc.opened.length
    await runOssThresholdAlert(p, exc, opts)
    expect(exc.opened.length).toBe(n)
  })
})

describe("oss dispatch origin (B178-02)", () => {
  const d = (
    net: number,
    buyer: string,
    dispatch: (string | null)[]
  ): ThresholdDocument => ({
    ...inv(net, "2027-03-01T00:00:00Z"),
    document: { buyer: { country_code: buyer }, net_minor: net },
    dispatch_countries: dispatch,
  })
  const action = (exc: RecordingExceptionPort) =>
    exc.opened.find((e) => e.reason_code === "oss_dispatch_other_ms")
      ?.recommended_action

  it("X->Y action follows DROPSHIP_TRANSPORT_BY", async () => {
    const run = async (transport: "seller" | "supplier" | null) => {
      const exc = new RecordingExceptionPort()
      const { p } = ports([d(100, "BE", ["DE"])], exc)
      const r = await runOssThresholdAlert(p, exc, { ...opts, transport })
      return { exc, r }
    }
    const u = await run(null)
    expect(action(u.exc)).toBe("dispatch_outside_home_route_check_supply_chain")
    expect(u.r.foreign_vat_countries).toEqual([])
    const s = await run("seller")
    expect(action(s.exc)).toBe("destination_vat_via_oss_from_first_euro")
    expect(s.r.foreign_vat_countries).toEqual([])
    const p = await run("supplier")
    expect(action(p.exc)).toBe("register_for_vat_in_buyer_country")
    // Supplier-carried transport: the sale is domestic in the buyer's state.
    expect(p.r.foreign_vat_countries).toEqual(["BE"])
    expect(p.exc.opened.map((e) => e.dedupe_key)).toContain(
      "foreign_vat_registration_needed:2027:BE"
    )
    expect(
      p.exc.opened.find((e) => e.reason_code === "oss_dispatch_other_ms")
        ?.evidence.dropship_transport
    ).toBe("supplier")
  })

  it("supplier transport into the seller's own state needs no foreign registration", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([d(100, "NL", ["DE"])], exc)
    const r = await runOssThresholdAlert(p, exc, {
      ...opts,
      transport: "supplier",
    })
    expect(r.foreign_vat_countries).toEqual([])
    expect(r.other_dispatch_countries).toEqual(["DE"])
  })

  it("a non-EU dispatch country is an import: own reason and action", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([d(100, "BE", ["CN"])], exc)
    const r = await runOssThresholdAlert(p, exc, {
      ...opts,
      transport: "seller",
    })
    expect(r.other_dispatch_countries).toEqual([])
    expect(r.third_country_dispatch).toEqual(["CN"])
    expect(r.level).toBe("over")
    const e = exc.opened.find(
      (x) => x.dedupe_key === "oss_dispatch_other_ms:2027:CN"
    )
    expect(e?.reason_code).toBe("oss_dispatch_third_country")
    expect(e?.recommended_action).toBe("check_import_ioss")
    expect(e?.severity).toBe("high")
  })

  it("the over alert says when dispatch, not the totals, forced it", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([d(100, "BE", ["DE"])], exc)
    await runOssThresholdAlert(p, exc, opts)
    const over = exc.opened.find((e) => e.reason_code === "oss_threshold_over")
    expect(over?.evidence.forced_by).toBe("dispatch")
    const exc2 = new RecordingExceptionPort()
    const { p: p2 } = ports([inv(1_000_001, "2027-02-01T00:00:00Z")], exc2)
    await runOssThresholdAlert(p2, exc2, opts)
    expect(exc2.opened[0].evidence.forced_by).toBe("totals")
  })
})

describe("supplierDispatchCountries", () => {
  it("parses id=CC pairs and ignores junk", () => {
    const { supplierDispatchCountries } = require("../oss-threshold-alert")
    const m = supplierDispatchCountries("sup_a=de, sup_b=NL,bad,sup_c=XYZ,=FR")
    expect([...m.entries()]).toEqual([
      ["sup_a", "DE"],
      ["sup_b", "NL"],
    ])
    expect(supplierDispatchCountries(undefined).size).toBe(0)
  })
})

describe("oss alerts open once (B178-09)", () => {
  const d = (dispatch: string): ThresholdDocument => ({
    ...inv(100, "2027-03-01T00:00:00Z"),
    document: { buyer: { country_code: "BE" }, net_minor: 100 },
    dispatch_countries: [dispatch],
  })
  it("a third-country dispatch alert is not opened twice", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([d("CN")], exc)
    const o = { ...opts, transport: "seller" as const }
    await runOssThresholdAlert(p, exc, o)
    const n = exc.opened.length
    await runOssThresholdAlert(p, exc, o)
    expect(exc.opened.length).toBe(n)
  })
  it("a foreign VAT registration alert is not opened twice", async () => {
    const exc = new RecordingExceptionPort()
    const { p } = ports([d("DE")], exc)
    const o = { ...opts, transport: "supplier" as const }
    await runOssThresholdAlert(p, exc, o)
    expect(exc.opened.map((e) => e.dedupe_key)).toContain(
      "foreign_vat_registration_needed:2027:BE"
    )
    const n = exc.opened.length
    await runOssThresholdAlert(p, exc, o)
    expect(exc.opened.length).toBe(n)
  })
})
