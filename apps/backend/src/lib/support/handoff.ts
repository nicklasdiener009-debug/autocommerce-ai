import { normalise } from "./classify"

/**
 * Human hand-off view of an escalated case (AG-010-12). The queue shows a
 * short, redacted excerpt of the customer's text so a person can triage
 * without opening every case: addresses, numbers, links and tokens are
 * masked, markup and invisible characters are removed, and the length is
 * capped. The excerpt is untrusted customer text shown as plain data.
 */

/** Most characters of the excerpt. */
export const HANDOFF_EXCERPT_CHARS = 280

const INVISIBLE_OR_TAGS = /[\p{Cf}͏ᅟᅠㅤﾠ︀-️\u{e0000}-\u{e007f}]/gu
const MARKUP =
  /<!--[\s\S]*?-->|<!--|-->|<\/?[a-z!?][^>]{0,200}>|<!\[cdata\[|\]\]>/gi

const MASKS: [RegExp, string][] = [
  [/https?:\/\/\S+|www\.\S+/gi, "[link]"],
  [/[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}/gi, "[email]"],
  // Long mixed letter and digit strings: order tokens, API keys, base64.
  [
    /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g,
    "[token]",
  ],
  [/[A-Za-z0-9+/]{32,}={0,2}/g, "[token]"],
  [
    /\b[a-z]{2}\d{2}(?:[ ]?[a-z0-9]{4}){2,7}(?:[ ]?[a-z0-9]{1,4})?\b/gi,
    "[iban]",
  ],
  [/(?<!\w)(?:\+|00)?\d(?:[\d ().-]{7,}\d)(?!\w)/g, "[number]"],
]

export function redactForHandoff(
  text: string,
  max = HANDOFF_EXCERPT_CHARS
): { excerpt: string; truncated: boolean; hidden_text_removed: boolean } {
  const cleaned = text.replace(INVISIBLE_OR_TAGS, "").replace(MARKUP, " ")
  const hidden_text_removed =
    cleaned.length !== text.length || /<!--/.test(text)
  let out = cleaned
  for (const [re, mask] of MASKS) out = out.replace(re, mask)
  out = out.replace(/\s+/g, " ").trim()
  const truncated = out.length > max
  if (truncated) out = out.slice(0, max).trimEnd() + "…"
  return { excerpt: out, truncated, hidden_text_removed }
}

/** True when `normalise` would read the text as empty: nothing to show. */
export const isBlank = (text: string): boolean => normalise(text) === ""
