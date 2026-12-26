import { join } from "node:path"
import { SHIPPING_RATES } from "../../markets/shipping"
import {
  DEFAULT_RETURN_POLICY,
  returnRefundCap,
} from "../../post-purchase/returns"
import { sellerFromEnv } from "../../invoicing/seller"

/**
 * B175-02: the storefront legal and info pages must say what the code does.
 * Page copy is read from the real content modules (storefront), constants
 * from the backend modules that enforce them. A drift fails here.
 * Drafts only: not a legal review (no lawyer is involved).
 */
/**
 * The storefront modules are loaded by path at run time (jest.requireActual)
 * on purpose: a static import would pull apps/storefront into the backend
 * tsc project (rootDir) and break the backend typecheck.
 */
const SF = join(process.cwd(), "..", "storefront", "lib", "legal-content")
const nlMod = jest.requireActual(join(SF, "content-nl")) as {
  nlDoc: (slug: string, s: unknown) => { sections: Section[] }
}
const deMod = jest.requireActual(join(SF, "content-de")) as {
  deDoc: (slug: string, s: unknown) => { sections: Section[] }
}
const sellerMod = jest.requireActual(join(SF, "seller")) as {
  PLACEHOLDER: string
  readSeller: (env: Record<string, string | undefined>) => {
    incomplete: boolean
    address: string
  }
}
const { nlDoc } = nlMod
const { deDoc } = deMod
const { PLACEHOLDER, readSeller } = sellerMod
type Section = { heading: string; paragraphs: string[]; items?: string[] }

type Locale = "nl" | "de"
type Slug = "terms" | "withdrawal" | "shipping" | "privacy" | "imprint"

const ENV = {
  LEGAL_SELLER_NAME: "Test BV",
  LEGAL_SELLER_ADDRESS: "Teststraat 1, 1234 AB Teststad",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
  LEGAL_SELLER_REGISTER: "Handelsregister Test",
  LEGAL_DELIVERY_DAYS: "2-4",
}

function page(locale: Locale, slug: Slug, env: Record<string, string> = ENV) {
  const seller = readSeller(env)
  const doc = (locale === "nl" ? nlDoc : deDoc)(slug, seller)
  return doc.sections
    .flatMap((s) => [s.heading, ...s.paragraphs, ...(s.items ?? [])])
    .join("\n")
}

const money = (minor: number, sep: "," | ".") =>
  `${Math.floor(minor / 100)}${sep}${String(minor % 100).padStart(2, "0")}`
const STATUTORY_WITHDRAWAL_DAYS = 14 // Directive 2011/83/EU Art. 9 (UNVERIFIED, not fetched)
const WORDS: Record<Locale, { days: RegExp; shipTo: string }> = {
  nl: { days: /(\d+) dagen/g, shipTo: "nl" },
  de: { days: /(\d+) Tage/g, shipTo: "de" },
}

describe.each(["nl", "de"] as const)("page vs code (%s)", (locale) => {
  it("withdrawal period on the withdrawal page is the statutory period", () => {
    const days = [
      ...page(locale, "withdrawal").matchAll(WORDS[locale].days),
    ].map((m) => Number(m[1]))
    expect(days.length).toBeGreaterThan(0)
    expect(new Set(days)).toEqual(new Set([STATUTORY_WITHDRAWAL_DAYS]))
  })

  it("return window on terms and shipping pages equals the code's default window", () => {
    for (const slug of ["terms", "shipping"] as const) {
      const days = [...page(locale, slug).matchAll(WORDS[locale].days)].map(
        (m) => Number(m[1])
      )
      expect(days.length).toBeGreaterThan(0)
      for (const d of days) expect(d).toBe(DEFAULT_RETURN_POLICY.window_days)
    }
    expect(DEFAULT_RETURN_POLICY.window_days).toBeGreaterThanOrEqual(
      STATUTORY_WITHDRAWAL_DAYS
    )
  })

  it("says the customer pays direct return cost, and the code refunds no return label", () => {
    const re =
      locale === "nl"
        ? /kosten van terugzending zijn voor jouw rekening/
        : /Du trägst die unmittelbaren Kosten der Rücksendung/
    const alt = /unmittelbaren Kosten der Rücksendung trägst du/
    for (const slug of ["withdrawal", "shipping"] as const) {
      const t = page(locale, slug)
      expect(re.test(t) || alt.test(t)).toBe(true)
    }
    // Code side: a refund for a partial return holds line value only (no shipping, no label).
    const r = returnRefundCap({
      ordered: [
        { order_line_id: "a", quantity: 2, total_minor: 2000 },
        { order_line_id: "b", quantity: 1, total_minor: 1000 },
      ],
      shipping_total_minor: 495,
      earlier: [],
      lines: [{ order_line_id: "a", quantity: 1 }],
    })
    expect(r.shipping_minor).toBe(0)
  })

  it("says standard delivery is refunded on withdrawal, and the code refunds it on a full withdrawal", () => {
    const t = page(locale, "withdrawal")
    expect(
      locale === "nl"
        ? /inclusief leveringskosten \(met uitzondering van extra kosten doordat je een duurdere leveringswijze dan onze goedkoopste standaardlevering hebt gekozen\)/
        : /einschließlich der Lieferkosten \(mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass du eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt hast\)/
    ).toEqual(expect.any(RegExp))
    expect(
      (locale === "nl"
        ? /inclusief leveringskosten \(met uitzondering van extra kosten doordat je een duurdere leveringswijze dan onze goedkoopste standaardlevering hebt gekozen\)/
        : /einschließlich der Lieferkosten \(mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass du eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt hast\)/
      ).test(t)
    ).toBe(true)
    const full = returnRefundCap({
      ordered: [{ order_line_id: "a", quantity: 1, total_minor: 2000 }],
      shipping_total_minor: 495,
      earlier: [],
      lines: [{ order_line_id: "a", quantity: 1 }],
    })
    expect(full.shipping_minor).toBe(495)
  })

  it("refund deadline text is the statutory 14 days (no code constant exists)", () => {
    const t = page(locale, "withdrawal")
    const re =
      locale === "nl"
        ? /onverwijld en uiterlijk 14 dagen nadat we je herroeping hebben ontvangen/
        : /unverzüglich und spätestens binnen 14 Tagen ab dem Tag zurück, an dem die Mitteilung über deinen Widerruf bei uns eingegangen ist/
    expect(re.test(t)).toBe(true)
  })

  it("shipping price and free threshold equal SHIPPING_RATES for the market", () => {
    const rate = SHIPPING_RATES[WORDS[locale].shipTo as "nl" | "de"]
    const t = page(locale, "shipping")
    expect(t).toContain(`EUR ${money(rate.amount_minor, ",")}`)
    expect(t).toContain(`EUR ${rate.free_from_minor / 100}`)
    // and the other market's price is not on this market's page
    const other = SHIPPING_RATES[locale === "nl" ? "de" : "nl"]
    expect(t).not.toContain(`EUR ${money(other.amount_minor, ",")}`)
  })

  it("delivery time on the shipping page is the configured LEGAL_DELIVERY_DAYS", () => {
    expect(page(locale, "shipping")).toContain(ENV.LEGAL_DELIVERY_DAYS)
    const unset = { ...ENV, LEGAL_DELIVERY_DAYS: "" }
    expect(page(locale, "shipping", unset)).toContain(PLACEHOLDER)
  })

  it("names no payment method the code does not configure (Stripe only, methods set in Stripe)", () => {
    const all = (["terms", "privacy", "shipping", "withdrawal"] as const)
      .map((s) => page(locale, s))
      .join("\n")
    expect(all).toMatch(/Stripe/)
    expect(all).not.toMatch(/iDEAL|PayPal|Klarna|Bancontact|SEPA|Sofort/i)
  })

  it("states prices as VAT-inclusive", () => {
    const t = page(locale, "terms") + page(locale, "shipping")
    expect(
      locale === "nl"
        ? /inclusief btw|incl\. btw/
        : /einschließlich gesetzlicher Umsatzsteuer|inkl\. MwSt/
    ).toBeInstanceOf(RegExp)
    expect(
      (locale === "nl"
        ? /inclusief btw|incl\. btw/
        : /einschließlich gesetzlicher Umsatzsteuer|inkl\. MwSt/
      ).test(t)
    ).toBe(true)
  })
})

describe("seller identity: one configuration feeds pages and invoices", () => {
  const INVOICE_ENV = {
    LEGAL_SELLER_NAME: "Test BV",
    LEGAL_SELLER_STREET: "Teststraat 1",
    LEGAL_SELLER_POSTAL_CODE: "1234 AB",
    LEGAL_SELLER_CITY: "Teststad",
    LEGAL_SELLER_COUNTRY: "NL",
    LEGAL_SELLER_VAT_ID: "NL000000000B01",
    LEGAL_SELLER_REGISTRATION: "KvK 00000000",
    LEGAL_SELLER_EMAIL: "info@example.invalid",
    LEGAL_DELIVERY_DAYS: "2-4",
    LEGAL_PAYMENT_METHODS: "Testkarte",
  }

  it.each(["nl", "de"] as const)(
    "the invoice variables alone also complete the %s imprint and terms",
    (locale) => {
      const inv = sellerFromEnv(INVOICE_ENV)
      expect(inv.complete).toBe(true)
      const t =
        page(locale, "imprint", INVOICE_ENV) +
        page(locale, "terms", INVOICE_ENV)
      // Phone, KvK number and representative stay optional placeholders by design.
      expect(readSeller(INVOICE_ENV).incomplete).toBe(false)
      expect(t).toContain(INVOICE_ENV.LEGAL_PAYMENT_METHODS)
      // B162-04: the accepted payment methods are required on the terms page.
      expect(
        readSeller({ ...INVOICE_ENV, LEGAL_PAYMENT_METHODS: "" }).incomplete
      ).toBe(true)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_NAME)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_STREET)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_CITY)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_VAT_ID)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_REGISTRATION)
      expect(t).toContain(INVOICE_ENV.LEGAL_SELLER_EMAIL)
      expect(inv.name).toBe(INVOICE_ENV.LEGAL_SELLER_NAME)
      expect(inv.vat_id).toBe(INVOICE_ENV.LEGAL_SELLER_VAT_ID)
    }
  )

  it("page-specific variables still win over the invoice ones", () => {
    const s = readSeller({
      ...INVOICE_ENV,
      LEGAL_SELLER_ADDRESS: "Other 9, 9999 ZZ Elders",
    })
    expect(s.address).toBe("Other 9, 9999 ZZ Elders")
  })
})
