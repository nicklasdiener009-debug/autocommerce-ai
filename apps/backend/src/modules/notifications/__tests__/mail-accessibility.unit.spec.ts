import { render } from "../templates"

const opts = { envLabel: "TEST", supportContact: "help@support.test" }
const order = {
  locale: "de-DE",
  display_id: 7,
  currency_code: "eur",
  items: [
    {
      title: "Mok",
      variant_title: null,
      quantity: 1,
      unit_price: 5,
      total: 5,
    },
  ],
  subtotal: 5,
  shipping_total: 0,
  tax_total: 1,
  total: 5,
  status_url: "https://shop.test/o/abc",
}
const parcel = { carrier_code: "dhl", tracking_url: "https://t.test/1" }

const CASES: [string, Record<string, unknown>, string][] = [
  ["order-confirmation", order, "de"],
  [
    "ops-payment-unreconciled",
    {
      cart_id: "c",
      payment_session_id: "p",
      payment_id: null,
      captured_at: null,
      amount: null,
      currency_code: null,
      source: "x",
    },
    "en",
  ],
  [
    "ops-alert",
    { summary: "s", kind: "firing", rule: "r", severity: "SEV1" },
    "en",
  ],
  [
    "fulfilment-shipped",
    { locale: "nl-NL", display_id: 3, parcels: [parcel] },
    "nl",
  ],
]

describe("mail accessibility (B114-09)", () => {
  it.each(CASES)(
    "%s: lang, charset, title, light-only colours, plain text",
    (tpl, data, lang) => {
      const r = render(tpl, data, opts)
      expect(r.html).toContain(`<html lang="${lang}">`)
      expect(r.html).toContain('<meta charset="utf-8">')
      expect(r.html).toContain('<meta name="color-scheme" content="light">')
      expect(r.html).toMatch(/<title>\[TEST\][^<]+<\/title>/)
      expect(r.html).toContain("background:#ffffff;color:#111111")
      expect(r.text.trim().length).toBeGreaterThan(20)
      expect(r.text).not.toMatch(/<[a-z]+[ >]/)
      // no empty or image-only links; no images without alt
      expect(r.html).not.toMatch(/<img(?![^>]*\balt=)/)
      expect(r.html).not.toMatch(/<a [^>]*><\/a>/)
    }
  )

  it("order mail: header cells have scope, link has visible text and the plain text carries the same URL", () => {
    const r = render("order-confirmation", order, opts)
    expect((r.html.match(/<th scope="col"/g) ?? []).length).toBe(4)
    expect(r.html).toMatch(
      /<a href="https:\/\/shop\.test\/o\/abc"[^>]*>[^<]+<\/a>/
    )
    expect(r.text).toContain("https://shop.test/o/abc")
  })

  it("test banner sets its own dark text colour", () => {
    const r = render("order-confirmation", order, opts)
    expect(r.html).toContain("background:#fde68a;color:#111111")
  })

  it("every link in html has an explicit colour", () => {
    const r = render("order-confirmation", order, opts)
    for (const a of r.html.match(/<a [^>]*>/g) ?? []) {
      expect(a).toContain("color:#0b57d0")
    }
  })
})
