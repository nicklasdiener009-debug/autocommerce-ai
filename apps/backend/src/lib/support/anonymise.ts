/**
 * Anonymisation of sent support replies on privacy erasure (B124-07, GDPR
 * decision G2, docs/operations/data-retention.md "GDPR decisions G2 and G5"). The reply text stays as
 * the record of what the store told the customer; the recipient (the name
 * after a greeting) and personal data the reply quotes are replaced by fixed
 * placeholders: e-mail addresses (the requester's own addresses first, then
 * any address), IBANs, phone numbers (9+ digits), NL postcodes and
 * street-and-number lines in nl/de/en. Pure and idempotent: a placeholder
 * never matches a pattern, so a second pass returns the same text.
 * Best-effort by design: free text can hold personal data no pattern sees.
 */

export const ANON = {
  name: "[name removed]",
  email: "[e-mail removed]",
  iban: "[IBAN removed]",
  phone: "[phone removed]",
  postcode: "[postcode removed]",
  address: "[address removed]",
} as const

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g
/** A run of digits with phone separators; replaced only with 9+ digits. */
const PHONE = /(?:\+|\b00)?\d[\d ().\/-]{6,}\d\b/g
const NL_POSTCODE = /\b[1-9]\d{3} ?(?!SA\b|SD\b|SS\b)[A-Z]{2}\b/g
/** A capitalised street name with a known suffix and a house number. */
const STREET =
  /\b(?:[A-ZÄÖÜ][\wÄÖÜäöüß'-]*\s)?[A-ZÄÖÜ][\wÄÖÜäöüß'-]*(?:straat|laan|weg|plein|gracht|kade|singel|dijk|steeg|straße|strasse|str\.|allee|gasse|platz| Street| Road| Avenue| Lane)\s+\d{1,5}(?:\s?[a-zA-Z](?![a-zA-Z]))?(?:[-/]\d{1,4})?/g
/**
 * A greeting at the start of a line followed by the recipient's name up to
 * the comma or exclamation mark (nl, de, en).
 */
const GREETING =
  /^([ \t]*(?:beste|hallo|hoi|geachte(?: heer| mevrouw)?|dear|hi|hello|liebe[rs]?|sehr geehrte[r]?(?: frau| herr)?|guten tag(?: frau| herr)?|moin)\s+)([^,!\n[]{1,60}?)(\s*[,!])/gim

export function anonymiseReply(
  body: string,
  known_emails: readonly string[] = []
): string {
  let out = body
  for (const e of known_emails) {
    const t = e.trim()
    if (t) out = out.replace(new RegExp(escape(t), "gi"), ANON.email)
  }
  out = out
    .replace(EMAIL, ANON.email)
    .replace(IBAN, ANON.iban)
    .replace(PHONE, (m) =>
      (m.match(/\d/g)?.length ?? 0) >= 9 ? ANON.phone : m
    )
    .replace(NL_POSTCODE, ANON.postcode)
    .replace(STREET, ANON.address)
    .replace(
      GREETING,
      (_m, g: string, _n: string, end: string) => `${g}${ANON.name}${end}`
    )
  return out
}
