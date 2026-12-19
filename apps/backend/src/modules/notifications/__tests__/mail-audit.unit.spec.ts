/**
 * B179-03: lifecycle mail audit. Every customer mail (order, shipped,
 * delivered, refund, return, privacy) in nl, de and en (fulfilment mails)
 * has a subject, rendered text and html, and no unrendered placeholder
 * (`{{ }}`, `${}`, `undefined`, `[object`, NaN).
 *
 * B179-08: every customer mail carries the seller identity footer
 * (LEGAL_SELLER_*), and the order confirmation carries the withdrawal
 * information with the model withdrawal form. Production refuses to render
 * a mail with an incomplete seller (fail closed).
 */
import { renderOrderConfirmation } from "../templates"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "../templates/customer"
import { FULFILMENT_TEMPLATES, renderFulfilment } from "../templates/fulfilment"
import {
  MailSellerNotConfiguredError,
  assertMailSeller,
  withdrawalHtml,
  withdrawalText,
} from "../templates/legal-footer"
import { mailOptionsFromEnv } from "../providers/email/options"

const SELLER_FIX = {
  name: "Shop Test B.V.",
  address_lines: ["Teststraat 1", "1234 AB Teststad"],
  country: "NL",
  vat_id: "NL000000000B01",
  registration: "KvK 00000000",
  email: "seller@example.test",
  complete: true,
}
const opts = {
  envLabel: "TEST",
  supportContact: "support@example.test",
  seller: SELLER_FIX,
}
const LEAK = /\{\{|\}\}|\$\{|undefined|\[object|NaN|\bnull\b/
const WITHDRAWAL = /Widerruf|herroep|withdraw/i
const SELLER_LABEL: Record<string, RegExp> = {
  nl: /^Verkoper: Shop Test B\.V\., Teststraat 1, 1234 AB Teststad, NL$/m,
  de: /^Verkäufer: Shop Test B\.V\., Teststraat 1, 1234 AB Teststad, NL$/m,
  en: /^Seller: Shop Test B\.V\., Teststraat 1, 1234 AB Teststad, NL$/m,
}
const langOf = (name: string) => name.split(" ").pop()!.slice(0, 2)

type Out = { subject: string; text: string; html: string }
type Case = { name: string; out: Out }

const cases: Case[] = []
for (const locale of ["nl-NL", "de-DE"] as const) {
  for (const t of CUSTOMER_TEMPLATES) {
    cases.push({
      name: `${t} ${locale}`,
      out: renderCustomerEmail(
        t,
        {
          locale,
          store_name: "Shop",
          display_id: 7,
          currency_code: "eur",
          amount: 12.5,
          carrier: "DHL",
          tracking_url: "https://track.example.test/t1",
          status_url: "https://shop.example.test/o/abc",
          confirm_url: "https://shop.example.test/confirm/xyz",
          reason: "Defect",
          reference: "PR-7",
        },
        opts
      ),
    })
  }
  cases.push({
    name: `order-confirmation ${locale}`,
    out: renderOrderConfirmation(
      {
        locale,
        display_id: 7,
        currency_code: "eur",
        items: [
          { title: "Mok", variant_title: "Blauw", quantity: 2, unit_price: 5, total: 10 },
        ],
        subtotal: 10,
        shipping_total: 4.95,
        tax_total: 2.1,
        total: 14.95,
        status_url: "https://shop.example.test/o/abc",
      },
      opts
    ),
  })
}
for (const locale of ["nl-NL", "de-DE", "en"]) {
  for (const t of Object.values(FULFILMENT_TEMPLATES)) {
    const out = renderFulfilment(
      t,
      {
        locale,
        display_id: 7,
        parcels: [
          {
            carrier_code: "DHL",
            tracking_number: "TRK123",
            tracking_url: "https://track.example.test/t1",
            estimated_delivery: "2026-12-24",
          },
        ],
      },
      opts
    )
    if (out) cases.push({ name: `${t} ${locale}`, out })
  }
}

// Mail kinds that must exist: guards against a template silently dropping out.
const REQUIRED = [
  "order-confirmation",
  "order-shipped",
  "fulfilment-delivered",
  "refund-issued",
  "return-received",
  "privacy-completed",
]

describe("lifecycle mail audit", () => {
  it("covers every lifecycle kind in nl and de", () => {
    for (const k of REQUIRED)
      for (const l of ["nl-NL", "de-DE"])
        expect(cases.some((c) => c.name === `${k} ${l}`)).toBe(true)
  })
  it("fulfilment mails render in en", () => {
    for (const t of Object.values(FULFILMENT_TEMPLATES))
      expect(cases.some((c) => c.name === `${t} en`)).toBe(true)
  })
  it.each(cases.map((c) => [c.name, c.out] as const))(
    "%s has subject, body and no unrendered placeholder",
    (_n, o) => {
      expect(o.subject.trim()).not.toBe("")
      expect(o.text.trim()).not.toBe("")
      expect(o.html.trim()).not.toBe("")
      expect(`${o.subject}\n${o.text}\n${o.html}`).not.toMatch(LEAK)
    }
  )
  it.each(cases.map((c) => [c.name, c.out] as const))(
    "%s carries the seller identity footer",
    (name, o) => {
      const l = langOf(name)
      expect(o.text).toMatch(SELLER_LABEL[l])
      expect(o.text).toContain("NL000000000B01")
      expect(o.text).toContain("KvK 00000000")
      expect(o.text).toContain("seller@example.test")
      expect(o.html).toContain("Shop Test B.V.")
      expect(o.html).toContain("NL000000000B01")
      // footer is the last block of the text body
      expect(o.text.trimEnd().endsWith("E-mail: seller@example.test") ||
        o.text.trimEnd().endsWith("E-Mail: seller@example.test") ||
        o.text.trimEnd().endsWith("Email: seller@example.test")).toBe(true)
    }
  )
  it("only the order confirmation carries withdrawal info, with 14 days and the model form", () => {
    const withW = cases.filter((c) => WITHDRAWAL.test(c.out.text)).map((c) => c.name)
    expect(withW.sort()).toEqual(["order-confirmation de-DE", "order-confirmation nl-NL"])
    const de = cases.find((c) => c.name === "order-confirmation de-DE")!.out
    expect(de.text).toContain("binnen 14 Tagen")
    expect(de.text).toContain("Muster-Widerrufsformular")
    expect(de.text).toContain("An: Shop Test B.V., Teststraat 1, 1234 AB Teststad, NL, seller@example.test")
    expect(de.html).toContain("Muster-Widerrufsformular")
    const nl = cases.find((c) => c.name === "order-confirmation nl-NL")!.out
    expect(nl.text).toContain("binnen 14 dagen")
    expect(nl.text).toContain("Modelformulier voor herroeping")
    expect(nl.text).toContain("Aan: Shop Test B.V., Teststraat 1, 1234 AB Teststad, NL, seller@example.test")
    expect(nl.html).toContain("Modelformulier voor herroeping")
  })
  it("withdrawal block renders in en", () => {
    const t = withdrawalText("en", SELLER_FIX, "support@example.test").join("\n")
    expect(t).toContain("within 14 days")
    expect(t).toContain("Model withdrawal form")
    expect(t).toContain("To: Shop Test B.V., Teststraat 1, 1234 AB Teststad, NL, seller@example.test")
    expect(withdrawalHtml("en", SELLER_FIX, "x")).toContain("Model withdrawal form")
  })
  it("withdrawal contact falls back to the support contact without a seller e-mail", () => {
    const t = withdrawalText("de-DE", { ...SELLER_FIX, email: "" }, "help@example.test").join("\n")
    expect(t).toContain("An: Shop Test B.V., Teststraat 1, 1234 AB Teststad, NL, help@example.test")
  })
  it("seller fields cannot inject html or break lines", () => {
    const out = renderCustomerEmail(
      "refund-issued",
      { locale: "de-DE", display_id: 7, currency_code: "eur", amount: 1 },
      { ...opts, seller: { ...SELLER_FIX, name: "<b>X</b>\nInjected: 1" } }
    )
    expect(out.html).not.toContain("<b>X</b>")
    expect(out.html).toContain("&lt;b&gt;X&lt;/b&gt;")
    expect(out.text).not.toMatch(/^Injected: 1/m)
  })

  describe("fail closed", () => {
    const saved = { ...process.env }
    const LEGAL = ["NAME", "STREET", "POSTAL_CODE", "CITY", "COUNTRY", "VAT_ID", "REGISTRATION", "EMAIL"]
    beforeEach(() => {
      for (const k of LEGAL) delete process.env[`LEGAL_SELLER_${k}`]
    })
    afterEach(() => {
      process.env = { ...saved }
    })
    const noSeller = { envLabel: "TEST", supportContact: "s@example.test" }
    const incomplete = { ...SELLER_FIX, vat_id: "[not configured]", complete: false }

    it("outside production an unset seller shows the visible placeholder", () => {
      const o = renderCustomerEmail("refund-issued", { locale: "nl-NL", display_id: 7 }, noSeller)
      expect(o.text).toContain("Verkoper: [not configured]")
    })
    it("production refuses to render any customer mail with an unset or incomplete seller", () => {
      process.env.AC_ENVIRONMENT = "production"
      expect(() =>
        renderCustomerEmail("refund-issued", { locale: "nl-NL", display_id: 7 }, noSeller)
      ).toThrow(MailSellerNotConfiguredError)
      expect(() =>
        renderCustomerEmail("refund-issued", { locale: "nl-NL", display_id: 7 }, { ...noSeller, seller: incomplete })
      ).toThrow(MailSellerNotConfiguredError)
      expect(() =>
        renderOrderConfirmation(
          { locale: "de-DE", display_id: 7, currency_code: "eur", items: [], subtotal: 0, shipping_total: 0, tax_total: 0, total: 0 },
          noSeller
        )
      ).toThrow(MailSellerNotConfiguredError)
      expect(() =>
        renderFulfilment(Object.values(FULFILMENT_TEMPLATES)[0], { locale: "en", display_id: 7, parcels: [] }, noSeller)
      ).toThrow(MailSellerNotConfiguredError)
    })
    it("production renders with a complete seller from the environment", () => {
      Object.assign(process.env, {
        AC_ENVIRONMENT: "production",
        LEGAL_SELLER_NAME: "Env Shop",
        LEGAL_SELLER_STREET: "Weg 2",
        LEGAL_SELLER_POSTAL_CODE: "10115",
        LEGAL_SELLER_CITY: "Berlin",
        LEGAL_SELLER_VAT_ID: "DE000000000",
      })
      const mo = mailOptionsFromEnv(process.env)
      expect(mo.seller?.complete).toBe(true)
      const o = renderCustomerEmail("refund-issued", { locale: "de-DE", display_id: 7 }, mo)
      expect(o.text).toContain("Verkäufer: Env Shop, Weg 2, 10115 Berlin")
      expect(o.text).toContain("USt-IdNr.: DE000000000")
    })
    it("staging and e2e (NODE_ENV=production, AC_ENVIRONMENT not production) boot and render with the placeholder", () => {
      for (const env of [
        { NODE_ENV: "production", AC_ENVIRONMENT: "staging" },
        { NODE_ENV: "production", AC_ENVIRONMENT: "e2e" },
        { NODE_ENV: "production" },
      ]) {
        expect(() => assertMailSeller(env)).not.toThrow()
        process.env = { ...saved }
        for (const k of LEGAL) delete process.env[`LEGAL_SELLER_${k}`]
        delete process.env.AC_ENVIRONMENT
        Object.assign(process.env, env)
        const o = renderCustomerEmail("refund-issued", { locale: "de-DE", display_id: 7 }, noSeller)
        expect(o.text).toContain("Verkäufer: [not configured]")
        const c = renderOrderConfirmation(
          { locale: "nl-NL", display_id: 7, currency_code: "eur", items: [], subtotal: 0, shipping_total: 0, tax_total: 0, total: 0 },
          noSeller
        )
        expect(c.text).toContain("Verkoper: [not configured]")
      }
    })
    it("startup check: production without a complete seller stops, otherwise passes", () => {
      expect(() => assertMailSeller({ AC_ENVIRONMENT: "production" })).toThrow(MailSellerNotConfiguredError)
      expect(() => assertMailSeller({ AC_ENVIRONMENT: "production", LEGAL_SELLER_NAME: "A" })).toThrow(
        MailSellerNotConfiguredError
      )
      expect(() => assertMailSeller({ NODE_ENV: "test" })).not.toThrow()
      expect(() =>
        assertMailSeller({
          AC_ENVIRONMENT: "production",
          LEGAL_SELLER_NAME: "A",
          LEGAL_SELLER_STREET: "B 1",
          LEGAL_SELLER_POSTAL_CODE: "1",
          LEGAL_SELLER_CITY: "C",
          LEGAL_SELLER_VAT_ID: "NL1",
        })
      ).not.toThrow()
    })
  })
})
