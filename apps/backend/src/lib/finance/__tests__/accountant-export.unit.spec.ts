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
