import { MedusaError } from "@medusajs/framework/utils"
import { renderOwnerDigest } from "./owner-digest"
import { renderFulfilment } from "./fulfilment"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "./customer"
import {
  resolveMailSeller,
  sellerFooterHtml,
  sellerFooterText,
  withdrawalHtml,
  withdrawalText,
  type MailSeller,
} from "./legal-footer"

/**
 * Email templates (docs/architecture/order-notifications.md section 5).
 * Plain TypeScript, no template engine: every value is escaped for HTML.
 * NL and DE wording is a first draft; native-speaker review is an owner task.
 * No legal, tax or company details are invented: the support line is a
 * placeholder from MAIL_SUPPORT_CONTACT.
 */

export const ORDER_CONFIRMATION = "order-confirmation"
export const OPS_PAYMENT_UNRECONCILED = "ops-payment-unreconciled"
export const OPS_ALERT = "ops-alert"
export const OWNER_DIGEST = "owner-digest"

export type EmailLocale = "nl-NL" | "de-DE"

export type OrderEmailItem = {
  title: string
  variant_title: string | null
  quantity: number
  unit_price: number
  total: number
}

/** The only order data passed to the email provider (section 6). */
export type OrderEmailData = {
  locale: EmailLocale
  display_id: number | string
  currency_code: string
  items: OrderEmailItem[]
  subtotal: number
  shipping_total: number
  tax_total: number
  total: number
  /** Signed order-status link (AG-016-05); https only, omitted when none. */
  status_url?: string
}

/** Operator alert: identifiers and amount only, no customer data. */
export type OpsUnreconciledData = {
  cart_id: string
  payment_session_id: string
  payment_id: string | null
  captured_at: string | null
  amount: number | null
  currency_code: string | null
  source: string
}

export type RenderOptions = {
  /** Shown in every subject and body, e.g. TEST or STAGING. Never empty. */
  envLabel: string
  supportContact: string
  /**
   * Seller identity for the footer (B179-08), from LEGAL_SELLER_* via
   * mailOptionsFromEnv. Absent: read from the environment at render time.
   * Production refuses to render with an incomplete seller.
   */
  seller?: MailSeller
}

export type Rendered = { subject: string; text: string; html: string }

const COPY: Record<
  EmailLocale,
  {
    subject: (ref: string) => string
    heading: string
    intro: string
    testNotice: string
    orderNumber: string
    status: string
    paid: string
    item: string
    quantity: string
    price: string
    lineTotal: string
    subtotal: string
    shipping: string
    tax: string
    total: string
    support: string
    statusLink: string
    invoiceNote: string
  }
> = {
  "nl-NL": {
    subject: (ref) => `Bevestiging van je bestelling ${ref}`,
    heading: "Bedankt voor je bestelling",
    intro: "We hebben je betaling ontvangen. Hieronder vind je een overzicht.",
    testNotice:
      "Dit is een testbericht uit een testomgeving. Er is geen echte bestelling geplaatst, er is niets betaald en er wordt niets geleverd.",
    orderNumber: "Bestelnummer",
    status: "Status",
    paid: "Betaald",
    item: "Artikel",
    quantity: "Aantal",
    price: "Prijs",
    lineTotal: "Totaal",
    subtotal: "Subtotaal",
    shipping: "Verzending",
    tax: "Waarvan btw",
    total: "Totaal",
    support: "Vragen?",
    statusLink: "Bekijk status en verzending van je bestelling",
    invoiceNote:
      "Je factuur (concept) kun je downloaden op de statuspagina van je bestelling.",
  },
  "de-DE": {
    subject: (ref) => `Bestätigung deiner Bestellung ${ref}`,
    heading: "Danke für deine Bestellung",
    intro:
      "Wir haben deine Zahlung erhalten. Hier ist eine Übersicht deiner Bestellung.",
    testNotice:
      "Dies ist eine Testnachricht aus einer Testumgebung. Es wurde keine echte Bestellung aufgegeben, nichts bezahlt und es wird nichts geliefert.",
    orderNumber: "Bestellnummer",
    status: "Status",
    paid: "Bezahlt",
    item: "Artikel",
    quantity: "Menge",
    price: "Preis",
    lineTotal: "Summe",
    subtotal: "Zwischensumme",
    shipping: "Versand",
    tax: "Enthaltene MwSt.",
    total: "Gesamt",
    support: "Fragen?",
    statusLink: "Status und Versand deiner Bestellung ansehen",
    invoiceNote:
      "Deine Rechnung (Entwurf) kannst du auf der Statusseite deiner Bestellung herunterladen.",
  },
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Strips CR/LF so no value can inject a header line into the subject. */
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim()
}

export function formatMoney(
  amount: number,
  currency: string,
  locale: EmailLocale
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount)
}

export function emailLocale(
  locale: unknown,
  countryCode: unknown
): EmailLocale {
  if (typeof locale === "string") {
    const l = locale.toLowerCase()
    if (l.startsWith("de")) {
      return "de-DE"
    }
    if (l.startsWith("nl")) {
      return "nl-NL"
    }
  }
  return countryCode === "de" ? "de-DE" : "nl-NL"
}

function label(opts: RenderOptions): string {
  const l = oneLine(opts.envLabel || "TEST")
  return l.length ? l : "TEST"
}

/** https URL without credentials, or null. */
function httpsOnly(v: unknown): string | null {
  if (typeof v !== "string") return null
  try {
    const u = new URL(v)
    return u.protocol === "https:" && !u.username && !u.password
      ? u.toString()
      : null
  } catch {
    return null
  }
}

export function renderOrderConfirmation(
  data: OrderEmailData,
  opts: RenderOptions
): Rendered {
  const c = COPY[data.locale] ?? COPY["nl-NL"]
  const env = label(opts)
  const ref = `#${data.display_id}`
  const money = (n: number) => formatMoney(n, data.currency_code, data.locale)
  const itemName = (i: OrderEmailItem) =>
    i.variant_title ? `${i.title} (${i.variant_title})` : i.title

  const subject = oneLine(`[${env}] ${c.subject(ref)}`)
  const statusUrl = httpsOnly(data.status_url)
  const seller = resolveMailSeller(opts.seller)

  const text = [
    `[${env}] ${c.testNotice}`,
    "",
    c.heading,
    c.intro,
    "",
    `${c.orderNumber}: ${ref}`,
    `${c.status}: ${c.paid}`,
    "",
    ...data.items.map(
      (i) =>
        `- ${itemName(i)}: ${i.quantity} x ${money(i.unit_price)} = ${money(i.total)}`
    ),
    "",
    `${c.subtotal}: ${money(data.subtotal)}`,
    `${c.shipping}: ${money(data.shipping_total)}`,
    `${c.tax}: ${money(data.tax_total)}`,
    `${c.total}: ${money(data.total)}`,
    ...(statusUrl ? ["", `${c.statusLink}: ${statusUrl}`] : []),
    "",
    c.invoiceNote,
    "",
    ...withdrawalText(data.locale, seller, opts.supportContact),
    "",
    `${c.support} ${opts.supportContact}`,
    "",
    ...sellerFooterText(data.locale, seller),
  ].join("\n")

  const e = escapeHtml
  const rows = data.items
    .map(
      (i) =>
        `<tr><td>${e(itemName(i))}</td><td style="text-align:right">${e(String(i.quantity))}</td><td style="text-align:right">${e(money(i.unit_price))}</td><td style="text-align:right">${e(money(i.total))}</td></tr>`
    )
    .join("")
  const html = `<!doctype html><html lang="${data.locale.slice(0, 2)}"><body style="font-family:sans-serif;color:#111">
<p style="background:#fde68a;padding:8px;font-weight:bold">[${e(env)}] ${e(c.testNotice)}</p>
<h1>${e(c.heading)}</h1>
<p>${e(c.intro)}</p>
<p>${e(c.orderNumber)}: <strong>${e(ref)}</strong><br>${e(c.status)}: ${e(c.paid)}</p>
<table cellpadding="4" style="border-collapse:collapse">
<thead><tr><th style="text-align:left">${e(c.item)}</th><th>${e(c.quantity)}</th><th>${e(c.price)}</th><th>${e(c.lineTotal)}</th></tr></thead>
<tbody>${rows}</tbody>
</table>
<p>${e(c.subtotal)}: ${e(money(data.subtotal))}<br>${e(c.shipping)}: ${e(money(data.shipping_total))}<br>${e(c.tax)}: ${e(money(data.tax_total))}<br><strong>${e(c.total)}: ${e(money(data.total))}</strong></p>
${statusUrl ? `<p><a href="${e(statusUrl)}">${e(c.statusLink)}</a></p>\n` : ""}<p>${e(c.invoiceNote)}</p>
${withdrawalHtml(data.locale, seller, opts.supportContact)}
<p>${e(c.support)} ${e(opts.supportContact)}</p>
${sellerFooterHtml(data.locale, seller)}
</body></html>`
  return { subject, text, html }
}

export function renderOpsUnreconciled(
  data: OpsUnreconciledData,
  opts: RenderOptions
): Rendered {
  const env = label(opts)
  const lines = [
    "A Stripe TEST payment was captured but no Medusa order exists after the threshold.",
    "Check it by hand; nothing is refunded or completed automatically.",
    "",
    `cart_id: ${data.cart_id}`,
    `payment_session_id: ${data.payment_session_id}`,
    `payment_id: ${data.payment_id ?? "n/a"}`,
    `captured_at: ${data.captured_at ?? "n/a"}`,
    `amount: ${data.amount ?? "n/a"} ${data.currency_code ?? ""}`.trim(),
    `detected_by: ${data.source}`,
  ]
  const text = lines.map(oneLine).join("\n")
  return {
    subject: oneLine(`[${env}] Payment captured without an order`),
    text,
    html: `<!doctype html><html><body><pre>${escapeHtml(text)}</pre></body></html>`,
  }
}

/** Operator alert (AG-015-21): rule id, severity, counts and opaque ids only. */
export function renderOpsAlert(
  data: Record<string, unknown>,
  opts: RenderOptions
): Rendered {
  const env = label(opts)
  const d = (data.details ?? {}) as Record<string, unknown>
  const lines = [
    String(data.summary ?? ""),
    "",
    `state: ${String(data.kind ?? "")}`,
    `rule: ${String(data.rule ?? "")}`,
    `severity: ${String(data.severity ?? "")}`,
    ...Object.entries(d).map(([k, v]) => `${k}: ${String(v)}`),
  ]
  const text = lines.map(oneLine).join("\n")
  return {
    subject: oneLine(
      `[${env}] ${data.kind === "recovered" ? "Recovered" : "Alert"} ${String(data.severity ?? "")}: ${String(data.rule ?? "")}`
    ),
    text,
    html: `<!doctype html><html><body><pre>${escapeHtml(text)}</pre></body></html>`,
  }
}

export function render(
  template: string,
  data: Record<string, unknown>,
  opts: RenderOptions
): Rendered {
  switch (template) {
    case ORDER_CONFIRMATION:
      return renderOrderConfirmation(data as unknown as OrderEmailData, opts)
    case OPS_PAYMENT_UNRECONCILED:
      return renderOpsUnreconciled(data as unknown as OpsUnreconciledData, opts)
    case OPS_ALERT:
      return renderOpsAlert(data, opts)
    case OWNER_DIGEST:
      return renderOwnerDigest(data as any, opts)
    default: {
      const f = renderFulfilment(template, data, opts)
      if (f) return f
      if ((CUSTOMER_TEMPLATES as readonly string[]).includes(template)) {
        return renderCustomerEmail(template, data as any, opts)
      }
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "ac-mail:unknown_template"
      )
    }
  }
}
