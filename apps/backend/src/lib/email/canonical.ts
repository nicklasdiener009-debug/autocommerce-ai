import { domainToASCII } from "node:url"

/**
 * Shared email canonicalisation (SEC-0915-65/66, AG-015-08d).
 *
 * Folds an address to one form so look-alike twins cannot dodge per-address
 * limits, consent subject keys or privacy-request matching: strip invisible
 * format characters (\p{Cf}), NFKC (full-width letters become plain), trim,
 * lower-case. The local part may use ASCII and Latin-script letters with
 * diacritics (jürgen@); the domain is converted to its punycode form
 * (müller-bau.de -> xn--mller-bau-... ). Any other script (Cyrillic, Greek,
 * ...) is refused, so mixed-script look-alikes cannot exist. Returns null
 * when refused.
 *
 * Hashes and subject keys derived before this change are not migrated: the
 * product has no launched data (pre-launch), so keys simply start fresh.
 */
// One character class, not an alternation: ASCII letters are in both sets,
// so `(?:a|b)+` backtracked exponentially on a refused character (B137-02).
const LOCAL_OK = /^[\x21-\x7e\p{Script=Latin}]+$/u
const DOMAIN_OK = LOCAL_OK

function fold(raw: string): string {
  return raw
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
}

export function canonicaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const folded = fold(raw)
  const at = folded.lastIndexOf("@")
  if (at < 1) return null
  const local = folded.slice(0, at)
  const domain = folded.slice(at + 1)
  if (!LOCAL_OK.test(local) || !DOMAIN_OK.test(domain)) return null
  const ascii = domainToASCII(domain)
  return ascii && /^[\x21-\x7e]+$/.test(ascii) ? `${local}@${ascii}` : null
}

/**
 * True when the address differs from its canonical form beyond case, outer
 * spaces and the domain's punycode spelling (so umlaut addresses are not twins).
 */
export function isEmailTwin(raw: string): boolean {
  const canonical = canonicaliseEmail(raw)
  if (canonical === null) return true
  const plain = raw.trim().toLowerCase().normalize("NFC")
  const at = plain.lastIndexOf("@")
  const asciiDomain = domainToASCII(plain.slice(at + 1))
  return canonical !== `${plain.slice(0, at)}@${asciiDomain}`
}
