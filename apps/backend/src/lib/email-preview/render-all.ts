import {
  ORDER_CONFIRMATION,
  render,
  type EmailLocale,
} from "../../modules/notifications/templates"
import { CUSTOMER_TEMPLATES } from "../../modules/notifications/templates/customer"
import { FULFILMENT_TEMPLATES } from "../../modules/notifications/templates/fulfilment"
import { renderAck } from "../support-intake/templates"

/**
 * Preview data for every customer-facing mail template (B138-03b). Pure
 * rendering with fake data; nothing is sent. Used by
 * scripts/org/render_mails.py and its test. Add new templates here.
 */
export type PreviewMail = {
  id: string
  locale: EmailLocale
  subject: string
  text: string
  html: string
}

const opts = { envLabel: "PREVIEW", supportContact: "help@shop.example" }
export const PREVIEW_LOCALES: EmailLocale[] = ["nl-NL", "de-DE"]

export function renderAllMails(): PreviewMail[] {
  const out: PreviewMail[] = []
  const add = (id: string, locale: EmailLocale, r: PreviewMail | any) =>
    out.push({ id, locale, subject: r.subject, text: r.text, html: r.html })
  for (const locale of PREVIEW_LOCALES) {
    add(
      ORDER_CONFIRMATION,
      locale,
      render(
        ORDER_CONFIRMATION,
        {
          locale,
          display_id: 1042,
          currency_code: "eur",
          items: [
            { title: "Mok", variant_title: "Wit", quantity: 2, unit_price: 12.5, total: 25 },
          ],
          subtotal: 25,
          shipping_total: 4.95,
          tax_total: 5.2,
          total: 29.95,
          status_url: "https://shop.example/order/status?t=preview",
        },
        opts
      )
    )
    for (const t of CUSTOMER_TEMPLATES) {
      add(
        t,
        locale,
        render(
          t,
          {
            locale,
            display_id: 1042,
            currency_code: "eur",
            amount: 12.5,
            carrier: "PostNL",
            tracking_url: "https://track.example/abc",
            confirm_url: "https://shop.example/newsletter/confirm?t=preview",
            reason: "Artikel gebruikt",
            reference: "PR-9",
          },
          opts
        )
      )
    }
    for (const t of Object.values(FULFILMENT_TEMPLATES)) {
      add(
        t,
        locale,
        render(
          t,
          {
            locale,
            display_id: 1042,
            parcels: [
              {
                carrier_code: "postnl",
                tracking_number: "3SABCD123",
                tracking_url: "https://track.example/abc",
                estimated_delivery: "2026-12-20",
              },
            ],
          },
          opts
        )
      )
    }
    for (const kind of ["question", "privacy_request"] as const) {
      add(
        `support-ack-${kind}`,
        locale,
        renderAck(
          { locale, kind, reference: "C-1", due_date: "2027-01-12" },
          opts
        )
      )
    }
  }
  return out
}

