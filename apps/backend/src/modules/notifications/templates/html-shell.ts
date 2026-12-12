/**
 * Shared HTML frame for every mail (B114-09). Readable in clients that force
 * a dark mode: foreground and background are both set explicitly and the mail
 * declares itself light-only, so a client never inverts only one of them.
 * Every mail has a charset, a title (the subject) and a language; the plain
 * text alternative is built by each template next to its HTML.
 */
export const MAIL_TEXT_COLOR = "#111111"
export const MAIL_LINK_COLOR = "#0b57d0"
/** Test-environment banner: dark text on amber, 12:1 contrast. */
export const MAIL_BANNER_STYLE =
  "background:#fde68a;color:#111111;padding:8px;font-weight:bold"

function attr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

export function mailLink(url: string, text: string): string {
  return `<a href="${attr(url)}" rel="noopener noreferrer" style="color:${MAIL_LINK_COLOR}">${attr(text)}</a>`
}

export function htmlShell(opts: {
  lang: string
  title: string
  body: string
}): string {
  return `<!doctype html><html lang="${attr(opts.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${attr(opts.title)}</title></head><body style="margin:0;padding:16px;background:#ffffff;color:${MAIL_TEXT_COLOR};font-family:sans-serif">
${opts.body}
</body></html>`
}
