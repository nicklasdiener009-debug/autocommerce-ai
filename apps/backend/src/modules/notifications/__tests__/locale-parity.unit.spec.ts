/**
 * B131-03: nl and de renderings of every customer template carry the same
 * data (reference, amount, links, carrier), have the same structure, and
 * never leak placeholders or "undefined".
 */
import { renderOrderConfirmation } from "../templates"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "../templates/customer"
import { FULFILMENT_TEMPLATES, renderFulfilment } from "../templates/fulfilment"

const opts = { envLabel: "TEST", supportContact: "support@example.test" }
const LOCALES = ["nl-NL", "de-DE"] as const
const TOKENS = [
  "#7",
  "12,50",
  "https://track.example.test/t1",
  "https://shop.example.test/o/abc",
  "https://shop.example.test/confirm/xyz",
  "DHL",
  "support@example.test",
]
const LEAK = /undefined|\[object|\$\{|\{\w+\}|NaN|null/

type Out = { subject: string; text: string; html: string }

function customer(t: string, locale: (typeof LOCALES)[number]): Out {
  return renderCustomerEmail(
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
      reason: "Beschädigt",
      reference: "PR-7",
    },
    opts
  )
}

const F_TOKENS = [
  "TRK123",
  "DHL",
  "https://track.example.test/t1",
  "support@example.test",
]
const present = (text: string, toks: string[]) =>
  toks.filter((t) => text.includes(t))
const nonEmptyLines = (s: string) => s.split("\n").filter((l) => l.trim())

describe("customer templates nl/de parity", () => {
  it.each([...CUSTOMER_TEMPLATES])("%s", (t) => {
    const [nl, de] = LOCALES.map((l) => customer(t, l))
    for (const o of [nl, de]) {
      expect(o.subject.trim()).not.toBe("")
      expect(o.text.trim()).not.toBe("")
      expect(o.html.trim()).not.toBe("")
      expect(`${o.subject}\n${o.text}\n${o.html}`).not.toMatch(LEAK)
    }
    expect(nl.subject).not.toBe(de.subject)
    expect(nl.text).not.toBe(de.text)
    // same structure: same number of text lines and html tags
    expect(nonEmptyLines(nl.text).length).toBe(nonEmptyLines(de.text).length)
    const tags = (h: string) => (h.match(/<[a-z0-9]+/gi) ?? []).length
    expect(tags(nl.html)).toBe(tags(de.html))
    // every data token present in one locale is present in the other
    expect(present(nl.text, TOKENS)).toEqual(present(de.text, TOKENS))
  })
})

describe("fulfilment templates nl/de parity", () => {
  const data = (locale: string) => ({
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
  })
  it.each(Object.values(FULFILMENT_TEMPLATES))("%s", (t) => {
    const nl = renderFulfilment(t, data("nl-NL"), opts)!
    const de = renderFulfilment(t, data("de-DE"), opts)!
    for (const o of [nl, de]) {
      expect(o.subject).toContain("#7")
      expect(`${o.subject}\n${o.text}\n${o.html}`).not.toMatch(LEAK)
    }
    expect(nl.text).not.toBe(de.text)
    expect(nonEmptyLines(nl.text).length).toBe(nonEmptyLines(de.text).length)
    expect(present(nl.text, F_TOKENS)).toEqual(present(de.text, F_TOKENS))
  })
})

describe("order confirmation nl/de parity", () => {
  const order = (locale: (typeof LOCALES)[number]) => ({
    locale,
    display_id: 7,
    currency_code: "eur",
    items: [
      {
        title: "Mok",
        variant_title: "Blauw",
        quantity: 2,
        unit_price: 5,
        total: 10,
      },
    ],
    subtotal: 10,
    shipping_total: 4.95,
    tax_total: 2.1,
    total: 14.95,
    status_url: "https://shop.example.test/o/abc",
  })
  it("same items, links and structure in both languages, no leaks", () => {
    const [nl, de] = LOCALES.map((l) => renderOrderConfirmation(order(l), opts))
    for (const o of [nl, de]) {
      expect(`${o.subject}\n${o.text}\n${o.html}`).not.toMatch(LEAK)
      for (const tok of [
        "#7",
        "Mok",
        "Blauw",
        "https://shop.example.test/o/abc",
      ])
        expect(o.text).toContain(tok)
    }
    expect(nl.text).not.toBe(de.text)
    expect(nonEmptyLines(nl.text).length).toBe(nonEmptyLines(de.text).length)
  })
})
