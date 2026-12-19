import {
  buildAccountantExport,
  crc32,
  ledgerTotals,
  monthRange,
  zipStored,
} from "../accountant-export"
import type { LedgerEntry } from "../types"

const e = (over: Partial<LedgerEntry>): LedgerEntry => ({
  id: "e1",
  store_id: "sc_a",
  order_id: "o1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "customer_capture_ref",
  amount_minor: 1000,
  currency: "eur",
  status: "confirmed",
  source: "medusa",
  source_ref: "r1",
  idempotency_key: "k1",
  corrects_entry_id: null,
  occurred_at: new Date("2026-11-15T10:00:00Z"),
  recorded_at: new Date("2026-11-15T10:00:00Z"),
  recorded_by: "system",
  ...over,
})

describe("accountant export", () => {
  it("month range is half-open UTC and rejects bad input", () => {
    expect(monthRange("2026-12").to.toISOString()).toBe(
      "2027-01-01T00:00:00.000Z"
    )
    expect(() => monthRange("2026-13")).toThrow()
    expect(() => monthRange("26-1")).toThrow()
  })

  it("keeps only the store and month; boundaries are exact", () => {
    const { files } = buildAccountantExport({
      store_id: "sc_a",
      month: "2026-11",
      entries: [
        e({ id: "in1" }),
        e({ id: "edge_start", occurred_at: new Date("2026-11-01T00:00:00Z") }),
        e({ id: "edge_end", occurred_at: new Date("2026-12-01T00:00:00Z") }),
        e({ id: "other_store", store_id: "sc_b" }),
      ],
    })
    expect(files["entries.csv"]).toContain("in1")
    expect(files["entries.csv"]).toContain("edge_start")
    expect(files["entries.csv"]).not.toContain("edge_end")
    expect(files["entries.csv"]).not.toContain("other_store")
  })

  it("totals reconcile per currency, signed, with no rounding drift", () => {
    const entries = [
      e({ id: "a", amount_minor: 1999 }),
      e({ id: "b", kind: "customer_refund_ref", amount_minor: -333 }),
      e({ id: "c", kind: "payment_fee", amount_minor: -61 }),
      e({
        id: "d",
        kind: "supplier_cost",
        amount_minor: -1200,
        status: "estimated",
      }),
      e({ id: "f", currency: "usd", amount_minor: 5 }),
    ]
    const t = ledgerTotals(entries)
    expect(t.reconciled).toBe(true)
    expect(t.grand).toEqual([
      { currency: "eur", entries: 4, amount_minor: "405" },
      { currency: "usd", entries: 1, amount_minor: "5" },
    ])
    expect(
      t.rows
        .filter((r) => r.currency === "eur")
        .reduce((n, r) => n + BigInt(r.amount_minor), 0n)
    ).toBe(405n)
  })

  it("large amounts sum exactly (BigInt)", () => {
    const big = Number.MAX_SAFE_INTEGER
    const t = ledgerTotals([
      e({ id: "a", amount_minor: big }),
      e({ id: "b", amount_minor: big }),
    ])
    expect(t.grand[0].amount_minor).toBe((BigInt(big) * 2n).toString())
    expect(t.reconciled).toBe(true)
  })

  it("refunds file holds only refund kinds; placeholders are header-only", () => {
    const { files } = buildAccountantExport({
      store_id: "sc_a",
      month: "2026-11",
      entries: [
        e({ id: "cap" }),
        e({ id: "ref", kind: "customer_refund_ref", amount_minor: -500 }),
        e({ id: "sref", kind: "supplier_refund", amount_minor: 200 }),
      ],
    })
    expect(files["refunds.csv"]).toContain("ref")
    expect(files["refunds.csv"]).not.toContain("cap,")
    for (const f of ["invoices.csv", "credit-notes.csv", "vat-by-country.csv"])
      expect(files[f].trim().split("\r\n")).toHaveLength(1)
    expect(files["vat-by-country.csv"]).toContain("oss_member_state")
    expect(files["manifest.txt"]).toContain("reconciled=true")
    expect(files["ledger-totals.csv"]).toContain(
      "reconciliation,ALL,ALL,eur,3,"
    )
  })

  it("empty month gives header-only files and OK check", () => {
    const { files, totals } = buildAccountantExport({
      store_id: "sc_a",
      month: "2026-10",
      entries: [],
    })
    expect(totals.reconciled).toBe(true)
    expect(files["entries.csv"].trim().split("\r\n")).toHaveLength(1)
    expect(files["ledger-totals.csv"]).toContain("OK")
  })

  it("is injection safe and carries no personal data columns", () => {
    const { files } = buildAccountantExport({
      store_id: "sc_a",
      month: "2026-11",
      entries: [e({ source_ref: "=HYPERLINK(1)" })],
    })
    expect(files["entries.csv"]).toContain("'=HYPERLINK(1)")
    expect(files["entries.csv"].split("\r\n")[0]).not.toMatch(
      /email|name|address/
    )
  })

  it("fills invoices, credit notes and VAT by country from issued documents", () => {
    const doc = (over: Record<string, unknown>) => ({
      series: "invoice" as const,
      number_text: "INV-000001",
      order_id: "o1",
      issued_at: "2026-11-10T09:00:00Z",
      currency: "EUR",
      gross_minor: 12100,
      document: {
        net_minor: 10000,
        vat_minor: 2100,
        gross_minor: 12100,
        vat: [
          {
            rate_bp: 2100,
            net_minor: 10000,
            vat_minor: 2100,
            gross_minor: 12100,
          },
        ],
        buyer: { country_code: "NL" },
        seller: { country: "NL" },
      },
      ...over,
    })
    const de = doc({
      number_text: "INV-000002",
      order_id: "o2",
      gross_minor: 11900,
      document: {
        net_minor: 10000,
        vat_minor: 1900,
        gross_minor: 11900,
        vat: [
          {
            rate_bp: 1900,
            net_minor: 10000,
            vat_minor: 1900,
            gross_minor: 11900,
          },
        ],
        buyer: { country_code: "DE" },
        seller: { country: "NL" },
      },
    })
    const credit = doc({
      series: "credit_note",
      number_text: "CN-000001",
      issued_at: "2026-11-12T09:00:00Z",
      gross_minor: -6050,
      document: {
        net_minor: -5000,
        vat_minor: -1050,
        gross_minor: -6050,
        vat: [
          {
            rate_bp: 2100,
            net_minor: -5000,
            vat_minor: -1050,
            gross_minor: -6050,
          },
        ],
        buyer: { country_code: "NL" },
        seller: { country: "NL" },
        original: { number_text: "INV-000001" },
      },
    })
    const outside = doc({
      number_text: "INV-000003",
      issued_at: "2026-12-01T00:00:00Z",
    })
    const { files } = buildAccountantExport({
      store_id: "sc_a",
      month: "2026-11",
      entries: [],
      documents: [doc({}), de, credit, outside],
    })
    expect(files["invoices.csv"].trim().split("\r\n")).toEqual([
      "invoice_number,order_id,issued_at,currency,net_minor,vat_minor,gross_minor",
      "INV-000001,o1,2026-11-10T09:00:00.000Z,EUR,10000,2100,12100",
      "INV-000002,o2,2026-11-10T09:00:00.000Z,EUR,10000,1900,11900",
    ])
    expect(files["credit-notes.csv"].trim().split("\r\n")[1]).toBe(
      "CN-000001,INV-000001,o1,2026-11-12T09:00:00.000Z,EUR,-5000,-1050,-6050"
    )
    expect(files["vat-by-country.csv"].trim().split("\r\n")).toEqual([
      "country,rate_bp,currency,net_minor,vat_minor,gross_minor,oss,oss_member_state",
      "DE,1900,EUR,10000,1900,11900,review,DE",
      "NL,2100,EUR,5000,1050,6050,no,",
    ])
    expect(files["manifest.txt"]).toContain("documents=3")
    expect(files["manifest.txt"]).not.toContain("placeholder")
    expect(files["manifest.txt"]).toContain("vat_scheme=undecided")
    // B162-05: the OSS column follows the owner's recorded VAT scheme.
    const vatRows = (vat_scheme: "oss_union" | "none") =>
      buildAccountantExport({
        store_id: "sc_a",
        month: "2026-11",
        entries: [],
        documents: [doc({}), de, credit, outside],
        vat_scheme,
      })
        .files["vat-by-country.csv"].trim()
        .split("\r\n")
        .slice(1)
    expect(vatRows("oss_union")).toEqual([
      "DE,1900,EUR,10000,1900,11900,yes,DE",
      "NL,2100,EUR,5000,1050,6050,no,",
    ])
    expect(vatRows("none")).toEqual([
      "DE,1900,EUR,10000,1900,11900,not_registered,DE",
      "NL,2100,EUR,5000,1050,6050,no,",
    ])

    // B178-02: the OSS column follows the dispatch country and, for an
    // intra-EU dropship, who carries the transport. Different routes are
    // separate rows, never summed.
    const deDrop = {
      ...de,
      number_text: "INV-000004",
      dispatch_countries: ["FR"],
    }
    const deLocal = {
      ...de,
      number_text: "INV-000005",
      dispatch_countries: ["DE"],
    }
    const dropRows = (transport: "seller" | "supplier" | null) => {
      const r = buildAccountantExport({
        store_id: "sc_a",
        month: "2026-11",
        entries: [],
        documents: [de, deDrop, deLocal],
        vat_scheme: "oss_union",
        dropship_transport: transport,
      }).files
      return {
        rows: r["vat-by-country.csv"].trim().split("\r\n").slice(1),
        manifest: r["manifest.txt"],
      }
    }
    expect(dropRows(null).rows).toEqual([
      "DE,1900,EUR,10000,1900,11900,local_registration,DE",
      "DE,1900,EUR,10000,1900,11900,review,DE",
      "DE,1900,EUR,10000,1900,11900,yes,DE",
    ])
    expect(dropRows(null).manifest).toContain("dropship_transport=undecided")
    expect(dropRows("seller").rows).toEqual([
      "DE,1900,EUR,10000,1900,11900,local_registration,DE",
      "DE,1900,EUR,20000,3800,23800,yes,DE",
    ])
    expect(dropRows("supplier").rows).toEqual([
      "DE,1900,EUR,20000,3800,23800,local_registration,DE",
      "DE,1900,EUR,10000,1900,11900,yes,DE",
    ])
  })

  it("zip: valid structure and crc", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926)
    const z = zipStored({ "a.csv": "x\r\n", "b.csv": "y" })
    expect(z.readUInt32LE(0)).toBe(0x04034b50)
    const end = z.length - 22
    expect(z.readUInt32LE(end)).toBe(0x06054b50)
    expect(z.readUInt16LE(end + 10)).toBe(2)
    const cdOffset = z.readUInt32LE(end + 16)
    expect(z.readUInt32LE(cdOffset)).toBe(0x02014b50)
  })
})
