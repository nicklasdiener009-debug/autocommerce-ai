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

  it("calendar-year boundary: 31 Dec vs 1 Jan (UTC given explicitly)", () => {
    const docs = [
      doc(900_000, "DE", "2026-12-31T23:59:59.999Z"),
      doc(100_000, "DE", "2027-01-01T00:00:00.000Z"),
    ]
    const run = (d: ThresholdDocument[], now: Date) =>
      ossThreshold(d, "NL", now, "UTC")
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
    // B170-05 (IR-201 L1): an unconverted document means the total is unknown.
    expect(r.level).toBe("warn80")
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

describe("oss threshold: non-EUR and year cut (B170-05, IR-201 L1/L2)", () => {
  it("a non-EUR cross-border document makes the level at least warn80", () => {
    const r = ossThreshold(
      [doc(100, "DE", "2027-03-01T00:00:00Z", "invoice", "USD")],
      "NL",
      NOW
    )
    expect(r.non_eur_documents).toBe(1)
    expect(r.level).toBe("warn80")
  })

  it("cuts the calendar year in the seller's timezone, not UTC", () => {
    // 2026-12-31 23:30 UTC = 2027-01-01 00:30 in Amsterdam: this year, not last.
    const d = doc(900_000, "DE", "2026-12-31T23:30:00Z")
    const nl = ossThreshold([d], "NL", NOW)
    expect(nl.cross_border_net_minor).toBe(900_000n)
    expect(nl.prev_year_net_minor).toBe(0n)
    const utc = ossThreshold([d], "NL", NOW, "UTC")
    expect(utc.cross_border_net_minor).toBe(0n)
    expect(utc.prev_year_net_minor).toBe(900_000n)
  })

  it("the year of now follows the timezone too", () => {
    const r = ossThreshold([], "NL", new Date("2026-12-31T23:30:00Z"))
    expect(r.year).toBe(2027)
  })

  it("credit notes with the same dispatch reduce the total", () => {
    const inv1 = {
      ...doc(500_000, "DE", "2027-02-01T00:00:00Z"),
      dispatch_countries: ["NL"],
    }
    const cn = {
      ...doc(100_000, "DE", "2027-03-01T00:00:00Z", "credit_note"),
      dispatch_countries: ["NL"],
    }
    // A supplier in the seller's own state counts only when the seller
    // carries the transport (IR-W2-241 M1).
    expect(
      ossThreshold([inv1, cn], "NL", NOW, undefined, "seller")
        .cross_border_net_minor
    ).toBe(400_000n)
  })

  it("domestic supplier, buyer abroad: counted only with seller transport (IR-W2-241 M1)", () => {
    const d = {
      ...doc(500_000, "DE", "2027-02-01T00:00:00Z"),
      dispatch_countries: ["NL"],
    }
    const seller = ossThreshold([d], "NL", NOW, undefined, "seller")
    expect(seller.cross_border_net_minor).toBe(500_000n)
    expect(seller.other_dispatch_countries).toEqual([])
    expect(seller.level).toBe("ok")
    const supplier = ossThreshold([d], "NL", NOW, undefined, "supplier")
    expect(supplier.cross_border_net_minor).toBe(0n)
    expect(supplier.other_dispatch_countries).toEqual(["NL"])
    expect(supplier.foreign_vat_countries).toEqual(["DE"])
    expect(supplier.level).toBe("over")
    expect(supplier.forced_by_dispatch).toBe(true)
    const unset = ossThreshold([d], "NL", NOW)
    expect(unset.cross_border_net_minor).toBe(0n)
    expect(unset.other_dispatch_countries).toEqual(["NL"])
    expect(unset.foreign_vat_countries).toEqual([])
    expect(unset.level).toBe("over")
    // Own stock (no supplier lines) is unchanged.
    const own = ossThreshold(
      [doc(500_000, "DE", "2027-02-01T00:00:00Z")],
      "NL",
      NOW
    )
    expect(own.cross_border_net_minor).toBe(500_000n)
    // Domestic buyer from a domestic supplier stays out of the total, no alert.
    const dom = ossThreshold(
      [
        {
          ...doc(500_000, "NL", "2027-02-01T00:00:00Z"),
          dispatch_countries: ["NL"],
        },
      ],
      "NL",
      NOW
    )
    expect(dom.other_dispatch_countries).toEqual([])
    expect(dom.level).toBe("ok")
  })
})
