/**
 * List-Unsubscribe headers (RFC 2369, one-click RFC 8058) for marketing mail
 * only. Transactional order and lifecycle mail never gets them. A template is
 * marketing only if listed here; the https URL must come from the caller
 * (data.list_unsubscribe_url, built with the signed one-click token).
 */
export const MARKETING_TEMPLATES: ReadonlySet<string> = new Set([
  "campaign",
  "newsletter",
])

export function listUnsubscribeHeaders(
  template: string,
  data: Record<string, unknown> | null | undefined
): Record<string, string> | undefined {
  if (!MARKETING_TEMPLATES.has(template)) return undefined
  const url = data?.list_unsubscribe_url
  if (typeof url !== "string" || !/^https:\/\/[^\s<>,]+$/.test(url)) {
    return undefined
  }
  const mailto = data?.list_unsubscribe_mailto
  const parts = [`<${url}>`]
  if (typeof mailto === "string" && /^[^\s<>,]+@[^\s<>,]+$/.test(mailto)) {
    parts.push(`<mailto:${mailto}>`)
  }
  return {
    "List-Unsubscribe": parts.join(", "),
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  }
}
