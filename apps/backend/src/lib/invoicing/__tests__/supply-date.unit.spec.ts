import {
  buildCreditNoteDocument,
  buildInvoiceDocument,
  type OrderFacts,
} from "../document"
import { layoutOf } from "../pdf"
import { sellerFromEnv } from "../seller"
import {
  capturedAtOf,
  shippedDateOf,
  supplyDateOf,
  type ShipmentFacts,
} from "../supply-date"

/**
 * B165-03: the invoice prints the ship date once the whole order has shipped,
 * otherwise the payment date under its own label (VAT Directive art. 65,
 * 226(7); B162-05 self-review, not checked by an accountant). Totals, VAT and
 * numbering are untouched; issued invoices are never rewritten.
 */
const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  display_id: 7,
  created_at: "2026-12-10T10:00:00.000Z",
  currency_code: "eur",
  locale: "nl-NL",
  buyer: { name: "Koper", address_lines: ["Straat 2"], country_code: "nl" },
  total_minor: 12_100,
  items: [
    {
      title: "Mok",
      variant_title: null,
      quantity: 2,
      unit_gross_minor: 6_050,
      gross_minor: 12_100,
      rate_bp: 2100,
    },
  ],
  shipping: [],
  ...over,
})

const so = (id: string, status: string) => ({ id, status })
const tr = (supplier_order_id: string, to_status: string, at: string) => ({
  supplier_order_id,
  to_status,
  at,
})
const PAID = "2026-12-10T10:05:00.000Z"

describe("shipped date", () => {
  it("single parcel: the date the supplier order shipped", () => {
    const f: ShipmentFacts = {
      supplier_orders: [so("so1", "shipped")],
      transitions: [
        tr("so1", "accepted", "2026-12-10T11:00:00Z"),
        tr("so1", "shipped", "2026-12-12T08:30:00Z"),
      ],
    }
    expect(shippedDateOf(f)).toBe("2026-12-12")
    expect(supplyDateOf(f, PAID)).toEqual({
      kind: "delivery",
      date: "2026-12-12",
    })
  })

  it("split parcels: the last supplier order to ship; delivered counts from its first ship", () => {
    const f: ShipmentFacts = {
      supplier_orders: [so("so1", "delivered"), so("so2", "shipped")],
      transitions: [
        tr("so1", "partially_shipped", "2026-12-11T09:00:00Z"),
        tr("so1", "shipped", "2026-12-12T09:00:00Z"),
        tr("so1", "delivered", "2026-12-14T09:00:00Z"),
        tr("so2", "shipped", "2026-12-13T23:59:00Z"),
      ],
    }
    expect(shippedDateOf(f)).toBe("2026-12-13")
  })

  it("partly shipped or still open: no ship date, payment date instead", () => {
    for (const status of ["partially_shipped", "processing", "accepted"]) {
      const f: ShipmentFacts = {
        supplier_orders: [so("so1", "shipped"), so("so2", status)],
        transitions: [tr("so1", "shipped", "2026-12-12T08:00:00Z")],
      }
      expect(shippedDateOf(f)).toBeNull()
      expect(supplyDateOf(f, PAID)).toEqual({
        kind: "payment",
        date: "2026-12-10",
      })
    }
  })

  it("no shipment yet or no supplier order: payment date", () => {
    expect(supplyDateOf(null, PAID)).toEqual({
      kind: "payment",
      date: "2026-12-10",
    })
    expect(
      supplyDateOf({ supplier_orders: [], transitions: [] }, PAID).kind
    ).toBe("payment")
  })

  it("cancelled or rejected supplier orders are skipped, all cancelled = payment", () => {
    const mixed: ShipmentFacts = {
      supplier_orders: [so("so1", "cancelled"), so("so2", "shipped")],
      transitions: [tr("so2", "shipped", "2026-12-15T07:00:00Z")],
    }
    expect(shippedDateOf(mixed)).toBe("2026-12-15")
    const none: ShipmentFacts = {
      supplier_orders: [so("so1", "cancelled"), so("so2", "rejected")],
      transitions: [],
    }
    expect(shippedDateOf(none)).toBeNull()
  })

  it("shipped without a recorded transition is not trusted", () => {
    expect(
      shippedDateOf({
        supplier_orders: [so("so1", "shipped")],
        transitions: [tr("so1", "shipped", "not a date")],
      })
    ).toBeNull()
  })

  it("payment date is the latest capture", () => {
    expect(
      capturedAtOf({
        payment_collections: [
          {
            payments: [
              { captured_at: "2026-12-10T10:05:00Z" },
              { captured_at: "2026-12-11T01:00:00Z" },
              { captured_at: null },
            ],
          },
        ],
      })
    ).toBe("2026-12-11T01:00:00.000Z")
    expect(capturedAtOf({})).toBeNull()
  })
})

describe("invoice document and layout", () => {
  const head = { number_text: "INV-000007", issued_at: "2026-12-10T10:06:00Z" }

  it("delivery: ship date under the delivery label, totals unchanged", () => {
    const plain = buildInvoiceDocument(facts(), SELLER)
    const d = buildInvoiceDocument(
      facts({ supply: { kind: "delivery", date: "2026-12-12" } }),
      SELLER
    )
    expect(d.supply_date).toBe("2026-12-12")
    expect(d.supply_date_kind).toBe("delivery")
    expect([d.net_minor, d.vat_minor, d.gross_minor, d.vat]).toEqual([
      plain.net_minor,
      plain.vat_minor,
      plain.gross_minor,
      plain.vat,
    ])
    const nl = layoutOf(d, head)
    expect(nl.meta[2]).toEqual(["Leveringsdatum (verzonden)", "2026-12-12"])
    expect(nl.notes.some((n) => n.includes("verzendbevestiging"))).toBe(false)
  })

  it("payment: payment date under its own label with a note, nl and de", () => {
    const supply = { kind: "payment" as const, date: "2026-12-10" }
    const nl = layoutOf(buildInvoiceDocument(facts({ supply }), SELLER), head)
    expect(nl.meta[2]).toEqual(["Datum vooruitbetaling", "2026-12-10"])
    expect(nl.notes).toContain(
      "Betaald voor levering; de verzenddatum staat in de verzendbevestiging."
    )
    const de = layoutOf(
      buildInvoiceDocument(facts({ supply, locale: "de-DE" }), SELLER),
      head
    )
    expect(de.meta[2]).toEqual(["Datum der Vorauszahlung", "2026-12-10"])
  })

  it("an invoice issued before B165-03 renders exactly as before", () => {
    const legacy = buildInvoiceDocument(facts(), SELLER)
    expect(legacy.supply_date).toBe("2026-12-10")
    expect("supply_date_kind" in legacy).toBe(false)
    expect(layoutOf(legacy, head).meta[2]).toEqual([
      "Leveringsdatum",
      "2026-12-10",
    ])
  })

  it("is deterministic and a credit note keeps the invoice's date and label", () => {
    const f = facts({ supply: { kind: "delivery", date: "2026-12-12" } })
    const a = buildInvoiceDocument(f, SELLER)
    expect(buildInvoiceDocument(f, SELLER)).toEqual(a)
    const cn = buildCreditNoteDocument(
      a,
      { number_text: "INV-000007", issued_at: head.issued_at },
      1_000
    )
    expect(cn.supply_date).toBe("2026-12-12")
    expect(cn.supply_date_kind).toBe("delivery")
  })
})
