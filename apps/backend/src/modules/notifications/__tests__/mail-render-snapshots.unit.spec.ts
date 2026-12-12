import { prepareRefundIssued } from "../customer-container"
import { POST_PURCHASE_MODULE } from "../../post-purchase"
import {
  ORDER_CANCELLED,
  ORDER_SHIPPED,
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_RECEIVED,
  RETURN_REJECTED,
  renderCustomerEmail,
} from "../templates/customer"
import { FULFILMENT_TEMPLATES, renderFulfilment } from "../templates/fulfilment"

/**
 * B111-08: rendered subject + text snapshots for the lifecycle mails (cancel,
 * return, shipping, delivered, refund) in nl and de, money formatting tied to
 * the order total, and no placeholder leaks.
 */
const opts = { envLabel: "TEST", supportContact: "help@shop.example" }
const LEAK = /undefined|null|NaN|\[object|\{\{|\}\}|%s|\$\{|\[Store name\]/
const ORDER_TOTAL_MINOR = 123457 // cents; major 1234.57 -> must show 1.234,57

const locales = ["nl-NL", "de-DE"] as const
const base = (locale: (typeof locales)[number]) => ({
  locale,
  display_id: 1042,
  currency_code: "eur",
  store_name: "Testwinkel",
  carrier: "PostNL",
  tracking_url: "https://track.example/3S123",
  status_url: "https://shop.example/order/1042/link?k=abc",
  reason: "Artikel beschadigd",
})
const strip = (s: string) => s.replace(/\s+/g, " ")

describe.each(locales)("customer lifecycle mails %s", (locale) => {
  const templates = [
    ORDER_SHIPPED,
    ORDER_CANCELLED,
    REFUND_ISSUED,
    RETURN_RECEIVED,
    RETURN_APPROVED,
    RETURN_REJECTED,
  ]
  it.each(templates)("%s: subject and text snapshot, no leaks", (t) => {
    const m = renderCustomerEmail(
      t,
      { ...base(locale), amount: ORDER_TOTAL_MINOR / 100 },
      opts
    )
    expect({ subject: m.subject, text: m.text }).toMatchSnapshot()
    for (const part of [m.subject, m.text, m.html])
      expect(part).not.toMatch(LEAK)
    expect(m.subject).toContain("#1042")
  })

  it("refund mail shows the order total with locale formatting", () => {
    const m = renderCustomerEmail(
      REFUND_ISSUED,
      { ...base(locale), amount: ORDER_TOTAL_MINOR / 100 },
      opts
    )
    expect(strip(m.text)).toMatch(/1\.234,57/)
    expect(m.text).not.toMatch(/1234\.57|1,234\.57/)
  })

  it("cent amounts are rounded to 2 decimals, never float noise", () => {
    // 0.1 + 0.2 style noise and a 3-decimal major amount
    for (const amount of [0.1 + 0.2, 19.995, 10.005, 5]) {
      const m = renderCustomerEmail(
        REFUND_ISSUED,
        { ...base(locale), amount },
        opts
      )
      // every money figure has exactly two decimals
      expect(m.text).not.toMatch(/\d,\d{3}(?!\d)(?<!\.\d,\d{3})\s*€|\d,\d{3,}/)
      expect(m.text).not.toMatch(/0,3000|0\.3000/)
    }
    const m = renderCustomerEmail(
      REFUND_ISSUED,
      { ...base(locale), amount: 5 },
      opts
    )
    expect(m.text).toContain("5,00")
  })
})

describe.each(locales)("refund mail amount from minor units %s", (locale) => {
  it("prepared amount equals the order total and renders the same figure", async () => {
    const q = {
      graph: async () => ({
        data: [
          {
            id: "order_1",
            display_id: 1042,
            email: "g@example.com",
            locale,
            currency_code: "eur",
            sales_channel_id: "sc_1",
            total: ORDER_TOTAL_MINOR / 100,
          },
        ],
      }),
    }
    const post = {
      resolve: (k: string) => {
        if (k !== POST_PURCHASE_MODULE) throw new Error("no")
        return {
          getRefund: async () => ({
            status: "succeeded",
            order_id: "order_1",
            currency: "eur",
            amount_minor: ORDER_TOTAL_MINOR,
          }),
        }
      },
    }
    const p: any = await prepareRefundIssued(q as any, post as any, "s:r")
    expect(p.kind).toBe("ready")
    expect(p.data.amount).toBeCloseTo(ORDER_TOTAL_MINOR / 100, 2)
    const m = renderCustomerEmail(REFUND_ISSUED, p.data, opts)
    expect(strip(m.text)).toContain("1.234,57")
  })
})

describe.each(locales)("shipping and delivered mails %s", (locale) => {
  const parcel = {
    carrier_code: "postnl",
    tracking_number: "3SABC1234567",
    tracking_url: "https://jouw.postnl.nl/track/3SABC1234567",
    estimated_delivery: "2026-12-14T00:00:00.000Z",
  }
  it.each(Object.entries(FULFILMENT_TEMPLATES))(
    "%s: subject and text snapshot, no leaks",
    (_k, template) => {
      const m = renderFulfilment(
        template,
        { locale, display_id: 1042, parcels: [parcel] } as any,
        opts
      )!
      expect({ subject: m.subject, text: m.text }).toMatchSnapshot()
      for (const part of [m.subject, m.text, m.html])
        expect(part).not.toMatch(LEAK)
    }
  )
})
