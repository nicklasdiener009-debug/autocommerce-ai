import { renderOrderConfirmation } from "../templates"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "../templates/customer"
import { FULFILMENT_TEMPLATES, renderFulfilment } from "../templates/fulfilment"
import { renderAck } from "../../../lib/support-intake/templates"

/** B133-05b: every outbound customer e-mail subject (nl, de) has no placeholder or undefined leak. */
const opts = { envLabel: "TEST", supportContact: "support@example.test" }
const LEAK = /\{\{|\}\}|\$\{|undefined|null|NaN|\[object|\[Store name\]/

const order = (locale: "nl-NL" | "de-DE") =>
  ({
    locale,
    display_id: 42,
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
  }) as never

function subjects(locale: "nl-NL" | "de-DE"): Record<string, string> {
  const out: Record<string, string> = {}
  for (const t of CUSTOMER_TEMPLATES)
    out[`customer:${t}`] = renderCustomerEmail(
      t,
      {
        locale,
        store_name: "Shop",
        display_id: 7,
        currency_code: "eur",
        amount: 9.5,
        carrier: "DHL",
        tracking_url: "https://example.test/t",
        reason: null,
        confirm_url: "https://example.test/c",
        reference: "REF1",
      },
      opts
    ).subject
  out["order-confirmation"] = renderOrderConfirmation(
    order(locale),
    opts
  ).subject
  for (const [kind, tpl] of Object.entries(FULFILMENT_TEMPLATES))
    out[`fulfilment:${kind}`] =
      renderFulfilment(tpl, { locale, display_id: 7, parcels: [] }, opts)
        ?.subject ?? ""
  for (const kind of ["question", "privacy_request"] as const)
    out[`ack:${kind}`] = renderAck(
      { locale, kind, reference: "R-1", due_date: "2026-12-31" },
      opts
    ).subject
  return out
}

describe.each(["nl-NL", "de-DE"] as const)("outbound subjects %s", (locale) => {
  const s = subjects(locale)
  it("covers every template", () => {
    expect(Object.keys(s).length).toBeGreaterThanOrEqual(
      CUSTOMER_TEMPLATES.length +
        1 +
        Object.keys(FULFILMENT_TEMPLATES).length +
        2
    )
  })
  it.each(Object.entries(s))(
    "%s has a clean, non-empty subject",
    (_k, subject) => {
      expect(subject.trim().length).toBeGreaterThan(3)
      expect(subject).not.toMatch(LEAK)
      expect(subject).not.toMatch(/[\r\n]/)
    }
  )
  it("matches the snapshot (reviewed wording)", () => {
    expect(s).toMatchSnapshot()
  })
})
