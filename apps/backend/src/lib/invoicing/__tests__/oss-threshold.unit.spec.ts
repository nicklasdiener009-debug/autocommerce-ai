import {
  isIntraEuDistanceSale,
  levelFor,
  ossAlertDedupeKey,
  ossThreshold,
  type ThresholdDocument,
} from "../oss-threshold"

/** B165-10: EUR 10,000 EU distance-sales threshold, per calendar year. */
const doc = (
  net: number,
  buyer: string,
  issued_at: string,
  series: "invoice" | "credit_note" = "invoice",
  currency = "EUR"
): ThresholdDocument => ({
  series,
  currency,
  issued_at,
  document: {
    buyer: { country_code: buyer },
    net_minor: series === "credit_note" ? -net : net,
  },
})
const NOW = new Date("2027-06-15T12:00:00Z")
const run = (docs: ThresholdDocument[], now = NOW) =>
  ossThreshold(docs, "NL", now)

describe("oss threshold", () => {
  it("under 80 % is ok", () => {
    const r = run([doc(799_999, "DE", "2027-03-01T00:00:00Z")])
    expect(r.cross_border_net_minor).toBe(799_999n)
    expect(r.level).toBe("ok")
  })

  it("exactly 80 % warns", () => {
    const r = run([
      doc(500_000, "DE", "2027-01-02T00:00:00Z"),
      doc(300_000, "BE", "2027-05-02T00:00:00Z"),
    ])
    expect(r.cross_border_net_minor).toBe(800_000n)
    expect(r.level).toBe("warn80")
  })

  it("exactly EUR 10,000 is not over, one cent more is", () => {
    expect(run([doc(1_000_000, "FR", "2027-02-01T00:00:00Z")]).level).toBe(
      "warn80"
    )
    expect(run([doc(1_000_001, "FR", "2027-02-01T00:00:00Z")]).level).toBe(
      "over"
    )
  })

  it("over 100 % is over", () => {
    const r = run([doc(1_500_000, "AT", "2027-02-01T00:00:00Z")])
    expect(r.level).toBe("over")
  })

  it("previous year over keeps the current year over", () => {
    const r = run([doc(1_000_001, "DE", "2026-11-01T00:00:00Z")])
    expect(r.cross_border_net_minor).toBe(0n)
    expect(r.prev_year_net_minor).toBe(1_000_001n)
    expect(r.level).toBe("over")
  })

  it("credit notes reduce the total", () => {
    const r = run([
      doc(900_000, "DE", "2027-02-01T00:00:00Z"),
      doc(200_000, "DE", "2027-03-01T00:00:00Z", "credit_note"),
    ])
    expect(r.cross_border_net_minor).toBe(700_000n)
    expect(r.level).toBe("ok")
  })

  it("credit notes subtract whatever sign the stored net has", () => {
    const d = doc(200_000, "DE", "2027-03-01T00:00:00Z", "credit_note")
    d.document.net_minor = 200_000
    const r = run([doc(900_000, "DE", "2027-02-01T00:00:00Z"), d])
    expect(r.cross_border_net_minor).toBe(700_000n)
  })

  it("domestic and non-EU sales are excluded", () => {
    const r = run([
      doc(5_000_000, "NL", "2027-02-01T00:00:00Z"),
      doc(5_000_000, "nl", "2027-02-01T00:00:00Z"),
      doc(5_000_000, "CH", "2027-02-01T00:00:00Z"),
      doc(5_000_000, "GB", "2027-02-01T00:00:00Z"),
      doc(5_000_000, "", "2027-02-01T00:00:00Z"),
      doc(100, "DE", "2027-02-01T00:00:00Z"),
    ])
    expect(r.cross_border_net_minor).toBe(100n)
    expect(r.documents_counted).toBe(1)
    expect(r.level).toBe("ok")
  })

  it("Greece as EL or GR is the same country", () => {
    expect(isIntraEuDistanceSale("EL", "GR")).toBe(false)
    expect(isIntraEuDistanceSale("GR", "EL")).toBe(false)
    expect(isIntraEuDistanceSale("GR", "NL")).toBe(true)
  })

  it("calendar-year boundary: 31 Dec vs 1 Jan UTC", () => {
    const docs = [
      doc(900_000, "DE", "2026-12-31T23:59:59.999Z"),
      doc(100_000, "DE", "2027-01-01T00:00:00.000Z"),
    ]
    const r = run(docs, new Date("2027-01-01T00:00:00Z"))
    expect(r.year).toBe(2027)
    expect(r.cross_border_net_minor).toBe(100_000n)
    expect(r.prev_year_net_minor).toBe(900_000n)
    expect(r.level).toBe("ok")
    const late = run(docs, new Date("2026-12-31T23:59:59Z"))
    expect(late.year).toBe(2026)
    expect(late.cross_border_net_minor).toBe(900_000n)
    expect(late.level).toBe("warn80")
  })

  it("older years and non-EUR documents are not counted", () => {
    const r = run([
      doc(5_000_000, "DE", "2025-06-01T00:00:00Z"),
      doc(5_000_000, "DE", "2027-06-01T00:00:00Z", "invoice", "SEK"),
    ])
    expect(r.cross_border_net_minor).toBe(0n)
    expect(r.prev_year_net_minor).toBe(0n)
    expect(r.non_eur_documents).toBe(1)
    expect(r.level).toBe("ok")
  })

  it("sums stay exact past Number.MAX_SAFE_INTEGER", () => {
    const big = Number.MAX_SAFE_INTEGER
    const r = run([
      doc(big, "DE", "2027-02-01T00:00:00Z"),
      doc(big, "DE", "2027-02-02T00:00:00Z"),
    ])
    expect(r.cross_border_net_minor).toBe(BigInt(big) * 2n)
  })

  it("refuses a missing or non-EU seller country", () => {
    expect(() => ossThreshold([], "", NOW)).toThrow("seller_country_not_eu")
    expect(() => ossThreshold([], "GB", NOW)).toThrow("seller_country_not_eu")
  })

  it("levels and keys", () => {
    expect(levelFor(0n, 0n)).toBe("ok")
    expect(levelFor(0n, 1_000_000n)).toBe("ok")
    expect(ossAlertDedupeKey(2027, "warn80")).toBe("oss_threshold:2027:warn80")
  })
})
