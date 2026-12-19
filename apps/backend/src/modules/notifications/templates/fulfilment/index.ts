import type { RenderOptions, Rendered } from "../index"
import {
  resolveMailSeller,
  sellerFooterHtml,
  sellerFooterText,
} from "../legal-footer"

/**
 * Fulfilment notices (commerce-operations.md 4.8, AG-009-04): shipped,
 * partially shipped, delayed and delivered, in nl-NL, de-DE and en. Plain
 * TypeScript like the order confirmation: every value is escaped for HTML,
 * subjects are one line. The data holds no address or name: only the order
 * number, carrier, tracking number, an already allow-listed https tracking
 * URL and an estimate exactly as the supplier or carrier reported it. NL and
 * DE wording is a first draft; native-speaker review is an owner task.
 */
export const FULFILMENT_TEMPLATES = {
  shipped: "fulfilment-shipped",
  partially_shipped: "fulfilment-partially-shipped",
  delayed: "fulfilment-delayed",
  delivered: "fulfilment-delivered",
} as const

export type FulfilmentKind = keyof typeof FULFILMENT_TEMPLATES
export type FulfilmentLocale = "nl-NL" | "de-DE" | "en"

export type FulfilmentParcel = {
  carrier_code: string | null
  tracking_number: string | null
  tracking_url: string | null
  /** ISO date as received, never generated. */
  estimated_delivery: string | null
}

export type FulfilmentEmailData = {
  locale: FulfilmentLocale
  display_id: number | string
  parcels: FulfilmentParcel[]
}

const KIND_BY_TEMPLATE = new Map<string, FulfilmentKind>(
  Object.entries(FULFILMENT_TEMPLATES).map(([k, t]) => [t, k as FulfilmentKind])
)

type Copy = {
  subject: Record<FulfilmentKind, (ref: string) => string>
  body: Record<FulfilmentKind, string>
  testNotice: string
  orderNumber: string
  carrier: string
  tracking: string
  trackingLink: string
  estimate: string
  support: string
}

const COPY: Record<FulfilmentLocale, Copy> = {
  "nl-NL": {
    subject: {
      shipped: (r) => `Je bestelling ${r} is verzonden`,
      partially_shipped: (r) => `Een deel van je bestelling ${r} is verzonden`,
      delayed: (r) => `Vertraging bij je bestelling ${r}`,
      delivered: (r) => `Je bestelling ${r} is bezorgd`,
    },
    body: {
      shipped: "Goed nieuws: alle artikelen van je bestelling zijn onderweg.",
      partially_shipped:
        "Een deel van je bestelling is onderweg. De rest volgt in een aparte zending; daarover krijg je een apart bericht.",
      delayed:
        "Een zending van je bestelling heeft vertraging. We houden de status in de gaten en laten het je weten zodra er nieuws is.",
      delivered: "Volgens de vervoerder is je bestelling bezorgd.",
    },
    testNotice:
      "Dit is een testbericht uit een testomgeving. Er is geen echte bestelling geplaatst en er wordt niets geleverd.",
    orderNumber: "Bestelnummer",
    carrier: "Vervoerder",
    tracking: "Trackingnummer",
    trackingLink: "Volg je zending",
    estimate: "Verwachte levering (volgens de vervoerder)",
    support: "Vragen?",
  },
  "de-DE": {
    subject: {
      shipped: (r) => `Deine Bestellung ${r} wurde versandt`,
      partially_shipped: (r) =>
        `Ein Teil deiner Bestellung ${r} wurde versandt`,
      delayed: (r) => `Verzögerung bei deiner Bestellung ${r}`,
      delivered: (r) => `Deine Bestellung ${r} wurde zugestellt`,
    },
    body: {
      shipped:
        "Gute Neuigkeiten: Alle Artikel deiner Bestellung sind unterwegs.",
      partially_shipped:
        "Ein Teil deiner Bestellung ist unterwegs. Der Rest folgt in einer eigenen Sendung; dazu bekommst du eine eigene Nachricht.",
      delayed:
        "Eine Sendung deiner Bestellung verzögert sich. Wir behalten den Status im Blick und melden uns, sobald es Neuigkeiten gibt.",
      delivered: "Laut Versanddienstleister wurde deine Bestellung zugestellt.",
    },
    testNotice:
      "Dies ist eine Testnachricht aus einer Testumgebung. Es wurde keine echte Bestellung aufgegeben und es wird nichts geliefert.",
    orderNumber: "Bestellnummer",
    carrier: "Versanddienstleister",
    tracking: "Sendungsnummer",
    trackingLink: "Sendung verfolgen",
    estimate: "Voraussichtliche Zustellung (laut Versanddienstleister)",
    support: "Fragen?",
  },
  en: {
    subject: {
      shipped: (r) => `Your order ${r} has shipped`,
      partially_shipped: (r) => `Part of your order ${r} has shipped`,
      delayed: (r) => `Your order ${r} is delayed`,
      delivered: (r) => `Your order ${r} has been delivered`,
    },
    body: {
      shipped: "Good news: every item of your order is on its way.",
      partially_shipped:
        "Part of your order is on its way. The rest follows in a separate parcel, and you will get a separate message for it.",
      delayed:
        "A parcel of your order is delayed. We are watching its status and will let you know as soon as there is news.",
      delivered: "According to the carrier, your order has been delivered.",
    },
    testNotice:
      "This is a test message from a test environment. No real order was placed and nothing will be delivered.",
    orderNumber: "Order number",
    carrier: "Carrier",
    tracking: "Tracking number",
    trackingLink: "Track your parcel",
    estimate: "Expected delivery (as reported by the carrier)",
    support: "Questions?",
  },
}

/** Locale of a fulfilment notice: the order's locale, else its destination country, else English. */
export function fulfilmentLocale(
  locale: unknown,
  countryCode: unknown
): FulfilmentLocale {
  const l = typeof locale === "string" ? locale.toLowerCase() : ""
  if (l.startsWith("de")) return "de-DE"
  if (l.startsWith("nl")) return "nl-NL"
  if (l.startsWith("en")) return "en"
  const c = typeof countryCode === "string" ? countryCode.toLowerCase() : ""
  if (c === "de" || c === "at") return "de-DE"
  if (c === "nl" || c === "be") return "nl-NL"
  return "en"
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim()
}

/** Only an https URL is shown (the supplier module already applied the carrier allow-list). */
function safeUrl(u: string | null): string | null {
  return typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null
}

function parcelLines(p: FulfilmentParcel, c: Copy): string[] {
  const out: string[] = []
  if (p.carrier_code) out.push(`${c.carrier}: ${oneLine(p.carrier_code)}`)
  if (p.tracking_number)
    out.push(`${c.tracking}: ${oneLine(p.tracking_number)}`)
  const url = safeUrl(p.tracking_url)
  if (url) out.push(`${c.trackingLink}: ${url}`)
  if (p.estimated_delivery)
    out.push(`${c.estimate}: ${oneLine(p.estimated_delivery).slice(0, 10)}`)
  return out
}

/** Renders a fulfilment template, or returns null when the template is not one of ours. */
export function renderFulfilment(
  template: string,
  data: Record<string, unknown>,
  opts: RenderOptions
): Rendered | null {
  const kind = KIND_BY_TEMPLATE.get(template)
  if (!kind) return null
  const d = data as unknown as FulfilmentEmailData
  const locale: FulfilmentLocale = COPY[d.locale] ? d.locale : "en"
  const c = COPY[locale]
  const env = oneLine(opts.envLabel || "") || "TEST"
  const ref = `#${oneLine(String(d.display_id ?? ""))}`
  const parcels = Array.isArray(d.parcels) ? d.parcels.slice(0, 20) : []
  const blocks = parcels.map((p) => parcelLines(p, c)).filter((b) => b.length)
  const subject = oneLine(`[${env}] ${c.subject[kind](ref)}`)
  const seller = resolveMailSeller(opts.seller)
  const text = [
    `[${env}] ${c.testNotice}`,
    "",
    c.body[kind],
    "",
    `${c.orderNumber}: ${ref}`,
    ...blocks.flatMap((b) => ["", ...b]),
    "",
    `${c.support} ${opts.supportContact}`,
    "",
    ...sellerFooterText(locale, seller),
  ].join("\n")
  const htmlBlocks = parcels
    .filter((p) => parcelLines(p, c).length)
    .map((p) => {
      const rows: string[] = []
      if (p.carrier_code)
        rows.push(`${esc(c.carrier)}: ${esc(oneLine(p.carrier_code))}`)
      if (p.tracking_number)
        rows.push(`${esc(c.tracking)}: ${esc(oneLine(p.tracking_number))}`)
      const url = safeUrl(p.tracking_url)
      if (url)
        rows.push(
          `<a href="${esc(url)}" rel="noopener noreferrer">${esc(c.trackingLink)}</a>`
        )
      if (p.estimated_delivery)
        rows.push(
          `${esc(c.estimate)}: ${esc(oneLine(p.estimated_delivery).slice(0, 10))}`
        )
      return `<p>${rows.join("<br>")}</p>`
    })
    .join("")
  const html = `<!doctype html><html lang="${locale.slice(0, 2)}"><body style="font-family:sans-serif;color:#111">
<p style="background:#fde68a;padding:8px;font-weight:bold">[${esc(env)}] ${esc(c.testNotice)}</p>
<p>${esc(c.body[kind])}</p>
<p>${esc(c.orderNumber)}: <strong>${esc(ref)}</strong></p>
${htmlBlocks}
<p>${esc(c.support)} ${esc(opts.supportContact)}</p>
${sellerFooterHtml(locale, seller)}
</body></html>`
  return { subject, text, html }
}
