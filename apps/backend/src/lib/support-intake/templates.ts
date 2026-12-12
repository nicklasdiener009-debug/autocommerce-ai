import { MedusaError } from "@medusajs/framework/utils"
/**
 * Acknowledgement texts for storefront contact requests (AG-010-02), in
 * nl-NL, de-DE and en. Plain TypeScript, every value HTML-escaped. The text
 * never repeats the customer's message (no reflection of untrusted text into
 * an e-mail) and contains no order data, promise, refund or delivery date.
 * NL and DE wording is a first draft; native-speaker review is an owner task.
 */

export type AckLocale = "nl-NL" | "de-DE" | "en"
export type AckKind = "question" | "privacy_request"

export const ACK_TEMPLATE_ID = "support-acknowledgement-v1"

export function localeFor(language: "nl" | "de" | "en"): AckLocale {
  return language === "nl" ? "nl-NL" : language === "de" ? "de-DE" : "en"
}

export type AckData = {
  locale: AckLocale
  kind: AckKind
  /** Case or request reference shown to the customer. */
  reference: string
  /** ISO date (YYYY-MM-DD) the privacy request is due; privacy only. */
  due_date?: string
}

export type AckOptions = {
  /** Shown in every subject and body, e.g. TEST. Never empty. */
  envLabel: string
  supportContact: string
}

export type RenderedAck = { subject: string; text: string; html: string }

type Copy = {
  subject: (ref: string) => string
  greeting: string
  question: string
  privacy: (due: string) => string
  reference: string
  noReply: string
  contact: string
}

const COPY: Record<AckLocale, Copy> = {
  "nl-NL": {
    subject: (ref) => `We hebben je bericht ontvangen (${ref})`,
    greeting: "Hallo,",
    question:
      "Bedankt voor je bericht. We hebben het ontvangen en een medewerker neemt contact met je op.",
    privacy: (due) =>
      `We hebben je privacyverzoek ontvangen. We controleren eerst je identiteit en reageren uiterlijk op ${due}.`,
    reference: "Je referentie",
    noReply: "Je hoeft niet op deze e-mail te antwoorden.",
    contact: "Contact",
  },
  "de-DE": {
    subject: (ref) => `Wir haben Ihre Nachricht erhalten (${ref})`,
    greeting: "Hallo,",
    question:
      "Vielen Dank für Ihre Nachricht. Wir haben sie erhalten, und ein Mitarbeiter meldet sich bei Ihnen.",
    privacy: (due) =>
      `Wir haben Ihre Datenschutzanfrage erhalten. Wir prüfen zuerst Ihre Identität und antworten spätestens am ${due}.`,
    reference: "Ihre Referenz",
    noReply: "Sie müssen auf diese E-Mail nicht antworten.",
    contact: "Kontakt",
  },
  en: {
    subject: (ref) => `We received your message (${ref})`,
    greeting: "Hello,",
    question:
      "Thank you for your message. We have received it and a member of our team will get back to you.",
    privacy: (due) =>
      `We have received your privacy request. We will first verify your identity and reply by ${due} at the latest.`,
    reference: "Your reference",
    noReply: "You do not need to reply to this e-mail.",
    contact: "Contact",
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

const invalid = (m: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, m)

const REF = /^[A-Za-z0-9_-]{1,64}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Long calendar date in the mail's language, e.g. 31 december 2026. */
export function formatDueDate(iso: string, locale: AckLocale): string {
  const d = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) throw invalid("due_date_required")
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(d)
}

export function renderAck(data: AckData, opts: AckOptions): RenderedAck {
  const c = COPY[data.locale]
  if (!c) throw invalid("unknown_locale")
  if (!REF.test(data.reference)) throw invalid("invalid_reference")
  if (!opts.envLabel) throw invalid("env_label_required")
  let body: string
  if (data.kind === "privacy_request") {
    if (!data.due_date || !DAY.test(data.due_date))
      throw invalid("due_date_required")
    body = c.privacy(formatDueDate(data.due_date, data.locale))
  } else body = c.question
  const label = `[${opts.envLabel}]`
  const subject = `${label} ${c.subject(data.reference)}`
  const text = [
    label,
    c.greeting,
    "",
    body,
    "",
    `${c.reference}: ${data.reference}`,
    c.noReply,
    `${c.contact}: ${opts.supportContact}`,
  ].join("\n")
  const e = escapeHtml
  const inner = [
    `<p><strong>${e(label)}</strong></p>`,
    `<p>${e(c.greeting)}</p>`,
    `<p>${e(body)}</p>`,
    `<p>${e(c.reference)}: <code>${e(data.reference)}</code></p>`,
    `<p>${e(c.noReply)}</p>`,
    `<p>${e(c.contact)}: ${e(opts.supportContact)}</p>`,
  ].join("\n")
  const html = `<!doctype html><html lang="${data.locale.slice(0, 2)}"><body style="font-family:sans-serif;color:#111">\n${inner}\n</body></html>`
  return { subject, text, html }
}
