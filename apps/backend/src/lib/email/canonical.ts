/**
 * Shared email canonicalisation (SEC-0915-65/66, AG-015-08d).
 *
 * Folds an address to one form so look-alike twins cannot dodge per-address
 * limits or consent subject keys: trim, strip invisible format characters
 * (zero-width, soft hyphen, bidi marks: \p{Cf}), NFKC (full-width letters
 * become plain), lower-case. Anything still outside printable ASCII
 * (Cyrillic or Greek look-alikes, other scripts) is refused rather than
 * mapped, so no address can have a confusable twin. Returns null when refused.
 *
 * Hashes and subject keys derived before this change are not migrated: the
 * product has no launched data (pre-launch), so keys simply start fresh.
 */
export function canonicaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const folded = raw
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
  return /^[\x21-\x7e]+$/.test(folded) ? folded : null
}

/** True when the address differs from its canonical form beyond case and outer spaces. */
export function isEmailTwin(raw: string): boolean {
  const canonical = canonicaliseEmail(raw)
  return canonical === null || canonical !== raw.trim().toLowerCase()
}
