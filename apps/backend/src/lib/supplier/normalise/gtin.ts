/**
 * GTIN/EAN validation (supplier-pipeline.md section 4): 8, 12, 13 or 14
 * digits with a valid GS1 mod-10 check digit. Spaces and hyphens are
 * removed first; anything else is invalid. All-zero codes are refused (they
 * pass the arithmetic but identify nothing). Matching uses the 14-digit form,
 * so a UPC-A and the same EAN-13 match.
 */

export type GtinResult =
  | { ok: true; gtin: string; gtin14: string }
  | { ok: false; reason: "format" | "length" | "check_digit" | "zero" }

export const GTIN_LENGTHS = [8, 12, 13, 14] as const

/** GS1 check digit for the digits before the check digit. */
export function gs1CheckDigit(body: string): number {
  let sum = 0
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48
    sum += i % 2 === 0 ? d * 3 : d
  }
  return (10 - (sum % 10)) % 10
}

export function validateGtin(input: unknown): GtinResult {
  if (typeof input !== "string") return { ok: false, reason: "format" }
  const s = input.trim().replace(/[ -]/g, "")
  if (!/^[0-9]+$/.test(s)) return { ok: false, reason: "format" }
  if (!(GTIN_LENGTHS as readonly number[]).includes(s.length))
    return { ok: false, reason: "length" }
  if (/^0+$/.test(s)) return { ok: false, reason: "zero" }
  if (gs1CheckDigit(s.slice(0, -1)) !== s.charCodeAt(s.length - 1) - 48)
    return { ok: false, reason: "check_digit" }
  return { ok: true, gtin: s, gtin14: s.padStart(14, "0") }
}
