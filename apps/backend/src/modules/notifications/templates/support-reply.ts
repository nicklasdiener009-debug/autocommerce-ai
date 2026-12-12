import { escapeHtml, type Rendered, type RenderOptions } from "./index"

/**
 * AG-010-36: a support reply a staff member wrote and approved. The body is
 * the stored, approved, copy-checked text; it is rendered as plain text
 * (HTML-escaped, no links made clickable). The subject carries the
 * environment label and the case reference only. First-draft wording, "du"
 * form (D-047).
 */
export const SUPPORT_REPLY = "support-reply"

export type SupportReplyData = {
  language: "nl" | "de" | "en"
  /** Case id shown as the reference. */
  reference: string
  body: string
}

const COPY = {
  nl: { subject: "Antwoord op je vraag", greeting: "Hallo," },
  de: { subject: "Antwort auf deine Anfrage", greeting: "Hallo," },
  en: { subject: "Reply to your question", greeting: "Hello," },
} as const

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim()
}

export function renderSupportReply(
  d: SupportReplyData,
  opts: RenderOptions
): Rendered {
  const lang = d?.language === "de" || d?.language === "en" ? d.language : "nl"
  const c = COPY[lang]
  const env = oneLine(opts.envLabel || "") || "TEST"
  const ref = oneLine(String(d?.reference ?? "")).slice(0, 64)
  const body = String(d?.body ?? "").replace(/\r\n?/g, "\n")
  const text = [c.greeting, "", body, "", oneLine(opts.supportContact)].join(
    "\n"
  )
  const e = escapeHtml
  const html = `<!doctype html><html lang="${lang}"><body style="font-family:sans-serif;color:#111">
<p>${e(c.greeting)}</p>
<p style="white-space:pre-wrap">${e(body)}</p>
<p>${e(oneLine(opts.supportContact))}</p>
</body></html>`
  return {
    subject: oneLine(`[${env}] ${c.subject}${ref ? ` (${ref})` : ""}`),
    text,
    html,
  }
}
