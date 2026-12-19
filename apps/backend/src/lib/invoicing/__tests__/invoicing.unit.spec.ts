import {
  allocateRefund,
  exponentOf,
  groupByRate,
  rateToBp,
  splitGross,
  toMinor,
  totalsOf,
} from "../calc"
import {
  InvoiceError,
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
  returnedByRate,
  type OrderFacts,
} from "../document"
import { COPY, layoutOf, money, renderPdf } from "../pdf"
import { sellerFromEnv } from "../seller"
import { renderOrderConfirmation } from "../../../modules/notifications/templates"

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
} as NodeJS.ProcessEnv)

const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  display_id: 42,
  created_at: "2026-12-10T10:00:00.000Z",
  currency_code: "eur",
  locale: "nl-NL",
  buyer: {
    name: "Test Koper",
    address_lines: ["Straat 2", "3011 AB Rotterdam"],
    country_code: "nl",
  },
  total_minor: 12_100 + 995,
  items: [
    {
      title: "Mok",
      variant_title: "Wit",
      quantity: 2,
      unit_gross_minor: 6_050,
      gross_minor: 12_100,
      rate_bp: 2100,
    },
  ],
  shipping: [{ name: "Verzending", gross_minor: 995, rate_bp: 2100 }],
  ...over,
})

describe("money maths", () => {
  it("converts major units and rates exactly", () => {
    expect(toMinor(19.99)).toBe(1999)
    expect(toMinor("0.29")).toBe(29)
    expect(rateToBp(21)).toBe(2100)
    expect(rateToBp(19)).toBe(1900)
    expect(() => rateToBp(-1)).toThrow()
  })

  it("splits gross into net and vat so they add up", () => {
    expect(splitGross(12_100, 2100)).toEqual({
      net_minor: 10_000,
      vat_minor: 2_100,
    })
    expect(splitGross(1_000, 1900)).toEqual({ net_minor: 840, vat_minor: 160 })
    expect(splitGross(500, 0)).toEqual({ net_minor: 500, vat_minor: 0 })
    expect(splitGross(-12_100, 2100)).toEqual({
      net_minor: -10_000,
      vat_minor: -2_100,
    })
  })

  it("net + vat === gross for every amount and rate", () => {
    for (const rate of [0, 700, 1900, 2100]) {
      for (let g = 0; g <= 3000; g += 7) {
        const s = splitGross(g, rate)
        expect(s.net_minor + s.vat_minor).toBe(g)
        expect(Number.isInteger(s.net_minor)).toBe(true)
      }
    }
  })

  it("groups per rate and totals them", () => {
    const g = groupByRate([
      {
        description: "a",
        quantity: 1,
        unit_gross_minor: 1190,
        gross_minor: 1190,
        rate_bp: 1900,
        kind: "item",
      },
      {
        description: "b",
        quantity: 1,
        unit_gross_minor: 1210,
        gross_minor: 1210,
        rate_bp: 2100,
        kind: "item",
      },
      {
        description: "c",
        quantity: 1,
        unit_gross_minor: 1190,
        gross_minor: 1190,
        rate_bp: 1900,
        kind: "item",
      },
    ])
    expect(g.map((x) => x.rate_bp)).toEqual([2100, 1900])
    expect(g[1].gross_minor).toBe(2380)
    expect(totalsOf(g).gross_minor).toBe(3590)
  })

  it("allocates a partial refund exactly across rate groups", () => {
    const groups = groupByRate([
      {
        description: "a",
        quantity: 1,
        unit_gross_minor: 3333,
        gross_minor: 3333,
        rate_bp: 1900,
        kind: "item",
      },
      {
        description: "b",
        quantity: 1,
        unit_gross_minor: 6667,
        gross_minor: 6667,
        rate_bp: 2100,
        kind: "item",
      },
    ])
    for (const refund of [1, 2, 3, 999, 5000, 9999, 10_000]) {
      const parts = allocateRefund(groups, refund)
      expect(parts.reduce((s, p) => s + p.gross_minor, 0)).toBe(refund)
      for (const p of parts)
        expect(p.net_minor + p.vat_minor).toBe(p.gross_minor)
    }
    expect(allocateRefund(groups, 10_000).map((p) => p.gross_minor)).toEqual([
      6667, 3333,
    ])
    expect(() => allocateRefund(groups, 10_001)).toThrow()
    expect(() => allocateRefund(groups, 0)).toThrow()
  })
})

describe("invoice document", () => {
  it("builds lines, vat per rate, shipping line and totals in minor units", () => {
    const d = buildInvoiceDocument(facts(), SELLER)
    expect(d.kind).toBe("invoice")
    expect(d.currency).toBe("EUR")
    expect(d.supply_date).toBe("2026-12-10")
    expect(d.lines.map((l) => l.kind)).toEqual(["item", "shipping"])
    expect(d.lines[0].description).toBe("Mok (Wit)")
    expect(d.vat).toEqual([
      {
        rate_bp: 2100,
        gross_minor: 13_095,
        net_minor: 10_822,
        vat_minor: 2_273,
      },
    ])
    expect(d.gross_minor).toBe(13_095)
    expect(d.net_minor + d.vat_minor).toBe(d.gross_minor)
  })

  it("handles mixed rates (DE 19 %, reduced 7 %)", () => {
    const d = buildInvoiceDocument(
      facts({
        total_minor: 1190 + 107 + 595,
        items: [
          {
            title: "A",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 1190,
            gross_minor: 1190,
            rate_bp: 1900,
          },
          {
            title: "B",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 107,
            gross_minor: 107,
            rate_bp: 700,
          },
        ],
        shipping: [{ name: "Versand", gross_minor: 595, rate_bp: 1900 }],
      }),
      SELLER
    )
    expect(d.vat.map((g) => g.rate_bp)).toEqual([1900, 700])
    expect(d.vat[0].gross_minor).toBe(1785)
    expect(d.vat[1]).toMatchObject({
      gross_minor: 107,
      net_minor: 100,
      vat_minor: 7,
    })
  })

  it("omits a free shipping line and refuses lines that miss the order total", () => {
    const free = buildInvoiceDocument(
      facts({
        total_minor: 12_100,
        shipping: [{ name: "Gratis", gross_minor: 0, rate_bp: 2100 }],
      }),
      SELLER
    )
    expect(free.lines.some((l) => l.kind === "shipping")).toBe(false)
    expect(() =>
      buildInvoiceDocument(facts({ total_minor: 1 }), SELLER)
    ).toThrow(InvoiceError)
  })

  it("builds a credit note that references the invoice and is negative", () => {
    const inv = buildInvoiceDocument(facts(), SELLER)
    const part = buildCreditNoteDocument(
      inv,
      { number_text: "INV-000007", issued_at: "2026-12-11T09:00:00.000Z" },
      5_000
    )
    expect(part.kind).toBe("credit_note")
    expect(part.original).toEqual({
      number_text: "INV-000007",
      issued_on: "2026-12-11",
    })
    expect(part.gross_minor).toBe(-5_000)
    expect(part.net_minor + part.vat_minor).toBe(-5_000)
    const full = buildCreditNoteDocument(
      inv,
      { number_text: "INV-000007", issued_at: "2026-12-11T09:00:00.000Z" },
      inv.gross_minor
    )
    expect(full.vat).toEqual(
      inv.vat.map((g) => ({
        rate_bp: g.rate_bp,
        gross_minor: -g.gross_minor,
        net_minor: -g.net_minor,
        vat_minor: -g.vat_minor,
      }))
    )
  })
})

describe("seller", () => {
  it("shows placeholders and is incomplete when nothing is configured", () => {
    const s = sellerFromEnv({} as NodeJS.ProcessEnv)
    expect(s.complete).toBe(false)
    expect(s.name).toMatch(/not configured/)
    expect(s.key).toBe("default")
  })
  it("reads LEGAL_SELLER_* and refuses an unsafe key", () => {
    expect(SELLER.complete).toBe(true)
    expect(SELLER.address_lines).toEqual(["Teststraat 1", "1011 AA Amsterdam"])
    expect(() =>
      sellerFromEnv({ LEGAL_SELLER_KEY: "a b" } as NodeJS.ProcessEnv)
    ).toThrow()
  })
})

describe("pdf", () => {
  const head = {
    number_text: "INV-000001",
    issued_at: "2026-12-11T09:00:00.000Z",
  }

  it("marks the draft in nl and de and shows seller, buyer, rates and totals", () => {
    const nl = layoutOf(buildInvoiceDocument(facts(), SELLER), head)
    expect(nl.draft).toBe(COPY["nl-NL"].draft)
    expect(nl.draft).toMatch(/CONCEPT/)
    expect(nl.title).toBe("Factuur")
    expect(nl.meta).toContainEqual(["Factuurnummer", "INV-000001"])
    expect(nl.seller).toContain("btw-nummer: NL000000000B01")
    expect(nl.buyer[0]).toBe("Test Koper")
    expect(nl.vatRows[0][0]).toBe("21 %")
    expect(nl.totalRow[0]).toBe("Totaal")
    const de = layoutOf(
      buildInvoiceDocument(facts({ locale: "de-DE" }), SELLER),
      head
    )
    expect(de.title).toBe("Rechnung")
    expect(de.draft).toMatch(/ENTWURF/)
    expect(de.meta[0][0]).toBe("Rechnungsnummer")
    expect(de.vatRows[0][0]).toBe("21 %")
  })

  it("shows the unit price exclusive of VAT (VAT Directive art. 226(8))", () => {
    const nl = layoutOf(buildInvoiceDocument(facts(), SELLER), head)
    expect(nl.head).toEqual([
      "Omschrijving",
      "Aantal",
      "Prijs excl. btw",
      "Prijs incl. btw",
      "btw %",
      "Bedrag incl. btw",
    ])
    // 60,50 incl. 21 % = 50,00 net; 9,95 incl. 21 % = 8,22 net (8.2231...).
    expect(nl.lines[0][2]).toBe(money(5_000, "EUR", "nl-NL"))
    expect(nl.lines[0][3]).toBe(money(6_050, "EUR", "nl-NL"))
    expect(nl.lines[nl.lines.length - 1][2]).toBe(money(822, "EUR", "nl-NL"))
    for (const r of nl.lines) expect(r).toHaveLength(nl.head.length)
  })

  it("words a credit note and its reference", () => {
    const inv = buildInvoiceDocument(facts({ locale: "de-DE" }), SELLER)
    const cn = buildCreditNoteDocument(
      inv,
      { number_text: "INV-000001", issued_at: head.issued_at },
      1_000
    )
    const l = layoutOf(cn, {
      number_text: "CN-000001",
      issued_at: head.issued_at,
    })
    // B162-05: "Gutschrift" is the German VAT term for self-billing.
    expect(l.title).toBe("Rechnungskorrektur")
    // 10,00 credited at 21 %: net unit 8,26 (10 / 1.21 = 8.264..., computed by hand).
    expect(l.head[2]).toBe("Preis netto")
    expect(l.lines[0][2]).toBe(money(-826, "EUR", "de-DE"))
    expect(
      l.meta.some(
        ([k, v]) => k === "Zur Rechnung" && v.startsWith("INV-000001")
      )
    ).toBe(true)
    expect(l.lines[0][0]).toMatch(/^Erstattung/)
  })

  it("renders a real PDF, the same bytes twice, in both languages", async () => {
    for (const locale of ["nl-NL", "de-DE"] as const) {
      const d = buildInvoiceDocument(facts({ locale }), SELLER)
      const a = await renderPdf(d, head)
      const b = await renderPdf(d, head)
      expect(a.subarray(0, 5).toString()).toBe("%PDF-")
      expect(a.length).toBeGreaterThan(1500)
      expect(a.equals(b)).toBe(true)
    }
  })

  it("the order confirmation e-mail points to the invoice, in nl and de", () => {
    const data = {
      locale: "nl-NL" as const,
      display_id: 1,
      currency_code: "eur",
      items: [],
      subtotal: 0,
      shipping_total: 0,
      tax_total: 0,
      total: 0,
    }
    const opts = { envLabel: "TEST", supportContact: "x" }
    expect(renderOrderConfirmation(data, opts).text).toMatch(/factuur/i)
    expect(
      renderOrderConfirmation({ ...data, locale: "de-DE" }, opts).text
    ).toMatch(/Rechnung/)
  })
})

describe("refunds over remaining rate groups (M2)", () => {
  const mixed = () =>
    buildInvoiceDocument(
      facts({
        total_minor: 10_000 + 1_090,
        items: [
          {
            order_line_id: "l21",
            title: "A",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 10_000,
            gross_minor: 10_000,
            rate_bp: 2100,
          },
          {
            order_line_id: "l9",
            title: "B",
            variant_title: null,
            quantity: 2,
            unit_gross_minor: 545,
            gross_minor: 1_090,
            rate_bp: 900,
          },
        ],
        shipping: [],
      }),
      SELLER
    )
  const ref = {
    number_text: "INV-000001",
    issued_at: "2026-12-11T09:00:00.000Z",
  }

  it("returning only the 9 % item credits only 9 % VAT", () => {
    const inv = mixed()
    const returned = returnedByRate(inv, [{ order_line_id: "l9", quantity: 2 }])
    expect(returned).toEqual([{ rate_bp: 900, gross_minor: 1_090 }])
    const cn = buildCreditNoteDocument(inv, ref, 1_090, inv.vat, returned)
    expect(cn.vat).toHaveLength(1)
    expect(cn.vat[0]).toMatchObject({ rate_bp: 900, gross_minor: -1_090 })
  })

  it("a returned item plus shipping/goodwill spills over the remainder only", () => {
    const inv = mixed()
    const returned = returnedByRate(inv, [{ order_line_id: "l9", quantity: 1 }])
    const cn = buildCreditNoteDocument(inv, ref, 1_000, inv.vat, returned)
    const by = Object.fromEntries(
      cn.vat.map((g) => [g.rate_bp, -g.gross_minor])
    )
    expect(by[900]).toBeGreaterThanOrEqual(545)
    expect(-cn.gross_minor).toBe(1_000)
    expect(cn.vat.reduce((s, g) => s + g.net_minor + g.vat_minor, 0)).toBe(
      cn.gross_minor
    )
  })

  it("repeated small refunds never push a group above its own remainder", () => {
    const base = buildInvoiceDocument(
      facts({
        total_minor: 2,
        items: [
          {
            title: "A",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 1,
            gross_minor: 1,
            rate_bp: 2100,
          },
          {
            title: "B",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 1,
            gross_minor: 1,
            rate_bp: 900,
          },
        ],
        shipping: [],
      }),
      SELLER
    )
    const credits: ReturnType<typeof buildCreditNoteDocument>[] = []
    for (let i = 0; i < 2; i++) {
      const rem = remainingGroups(base, credits)
      credits.push(buildCreditNoteDocument(base, ref, 1, rem))
    }
    const rem = remainingGroups(base, credits)
    expect(rem.map((g) => g.gross_minor)).toEqual([0, 0])
    for (const c of credits)
      for (const g of c.vat) expect(g.gross_minor).toBeGreaterThanOrEqual(-1)
    expect(() => buildCreditNoteDocument(base, ref, 1, rem)).toThrow(/exceed/)
  })

  it("partial credit notes of one rate sum to the invoice VAT (D2)", () => {
    const inv = buildInvoiceDocument(
      facts({
        total_minor: 1000,
        items: [
          {
            order_line_id: "l1",
            title: "A",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 1000,
            gross_minor: 1000,
            rate_bp: 2100,
          },
        ],
        shipping: [],
      }),
      SELLER
    )
    expect(inv.vat_minor).toBe(174)
    const credits: ReturnType<typeof buildCreditNoteDocument>[] = []
    for (const amount of [1, 999]) {
      const rem = remainingGroups(inv, credits)
      credits.push(buildCreditNoteDocument(inv, ref, amount, rem))
    }
    expect(credits.reduce((s, c) => s - c.vat_minor, 0)).toBe(174)
    expect(credits.reduce((s, c) => s - c.net_minor, 0)).toBe(826)
    expect(remainingGroups(inv, credits)[0].vat_minor).toBe(0)
  })

  it("randomised partial refunds stay within every group and add up", () => {
    const inv = mixed()
    let seed = 7
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647) % n) + 1
    const credits: ReturnType<typeof buildCreditNoteDocument>[] = []
    for (let i = 0; i < 40; i++) {
      const rem = remainingGroups(inv, credits)
      const left = rem.reduce((s, g) => s + g.gross_minor, 0)
      if (left === 0) break
      const amount = Math.min(left, rnd(900))
      credits.push(buildCreditNoteDocument(inv, ref, amount, rem))
      for (const g of remainingGroups(inv, credits))
        expect(g.gross_minor).toBeGreaterThanOrEqual(0)
    }
    const credited = credits.reduce((s, c) => s - c.gross_minor, 0)
    expect(credited).toBeLessThanOrEqual(inv.gross_minor)
  })
})

describe("currency (L2)", () => {
  it("knows EUR only and prints the invoice currency", () => {
    expect(exponentOf("eur")).toBe(2)
    expect(() => exponentOf("jpy")).toThrow()
    const d = buildInvoiceDocument(facts(), SELLER)
    expect(
      layoutOf(d, {
        number_text: "INV-000001",
        issued_at: "2026-12-11T09:00:00.000Z",
      }).notes[0]
    ).toContain("EUR")
  })
})
