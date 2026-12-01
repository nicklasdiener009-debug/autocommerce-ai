import { createHash } from "node:crypto"
import type { Attribute } from "../contract"
import { NormaliseError } from "./errors"
import { boundedOriginal, normaliseText, TEXT_LIMITS } from "./text"

/**
 * Attribute normalisation (supplier-pipeline.md section 6.2): a fixed key
 * vocabulary, synonyms (built-in DE/NL/EN plus `MappingConfig.attribute_keys`),
 * units converted to g, mm and ml with integer or 3-decimal string values
 * (bigint arithmetic, no floats), unknown keys as `spec:<slug>`, and the
 * supplier's original text always kept.
 */

export const ATTRIBUTE_KEYS = [
  "size",
  "colour",
  "material",
  "weight",
  "length",
  "width",
  "height",
  "model",
  "manufacturer",
] as const
export const MAX_ATTRIBUTES = 100

const SYNONYMS: Record<string, (typeof ATTRIBUTE_KEYS)[number]> = {
  size: "size",
  größe: "size",
  groesse: "size",
  maat: "size",
  grootte: "size",
  colour: "colour",
  color: "colour",
  farbe: "colour",
  kleur: "colour",
  material: "material",
  materiaal: "material",
  stoff: "material",
  weight: "weight",
  gewicht: "weight",
  length: "length",
  länge: "length",
  laenge: "length",
  lengte: "length",
  width: "width",
  breite: "width",
  breedte: "width",
  height: "height",
  höhe: "height",
  hoehe: "height",
  hoogte: "height",
  model: "model",
  modell: "model",
  manufacturer: "manufacturer",
  hersteller: "manufacturer",
  fabrikant: "manufacturer",
}

type Unit = "g" | "mm" | "ml"
/** Unit word → canonical unit and the factor as a power of ten (may be negative). */
const UNITS: Record<string, { unit: Unit; exp: number }> = {
  mg: { unit: "g", exp: -3 },
  g: { unit: "g", exp: 0 },
  kg: { unit: "g", exp: 3 },
  mm: { unit: "mm", exp: 0 },
  cm: { unit: "mm", exp: 1 },
  dm: { unit: "mm", exp: 2 },
  m: { unit: "mm", exp: 3 },
  ml: { unit: "ml", exp: 0 },
  cl: { unit: "ml", exp: 1 },
  dl: { unit: "ml", exp: 2 },
  l: { unit: "ml", exp: 3 },
}
const KEY_UNIT: Partial<Record<string, Unit>> = {
  weight: "g",
  length: "mm",
  width: "mm",
  height: "mm",
}

/** `original` is passed back when re-normalising a canonical attribute. */
export type RawAttribute = {
  name: string
  value: string
  unit?: string
  original?: string
}

const fold = (s: string) =>
  s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ")

/** ASCII slug for `spec:<slug>`; a name with no ASCII letters gets a short hash. */
export function specSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")
  return (
    slug ||
    `x${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 8)}`
  )
}

export function attributeKey(
  name: string,
  configured: Record<string, string> = {}
): string {
  const f = fold(name)
  if ((ATTRIBUTE_KEYS as readonly string[]).includes(f)) return f
  if (/^spec:[a-z0-9]+(-[a-z0-9]+)*$/.test(f) && f.length <= 45) return f
  const mapped = Object.entries(configured).find(([k]) => fold(k) === f)?.[1]
  if (mapped !== undefined) {
    const m = fold(mapped)
    if ((ATTRIBUTE_KEYS as readonly string[]).includes(m)) return m
    return `spec:${specSlug(m.replace(/^spec:/, ""))}`
  }
  // Own keys only: a supplier name like "constructor" must not hit Object.prototype.
  return Object.prototype.hasOwnProperty.call(SYNONYMS, f)
    ? SYNONYMS[f]
    : `spec:${specSlug(f)}`
}

/** How numbers in supplier attribute text are written (MappingConfig). */
export type NumberFormat = {
  decimal_separator: "." | ","
  thousands_separator?: "" | "." | "," | " "
}
/** Canonical attribute values: `.` decimals, no grouping. */
export const CANONICAL_NUMBER: NumberFormat = { decimal_separator: "." }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Splits a number written in `format` into whole and fraction digits. Without
 * a format, one `.` or `,` followed by exactly three digits is ambiguous
 * ("1.500" may be 1500 or 1.5) and returns "ambiguous"; never a guess
 * (supplier-pipeline.md 6.3).
 */
function splitNumber(
  num: string,
  format?: NumberFormat
): { whole: string; frac: string } | "ambiguous" | null {
  if (format) {
    const t = format.thousands_separator ?? ""
    const d = format.decimal_separator
    if (t === d) return null
    const intPart = t ? `\\d{1,3}(?:${esc(t)}\\d{3})+|\\d+` : "\\d+"
    const m = new RegExp(`^(${intPart})(?:${esc(d)}(\\d{1,6}))?$`).exec(num)
    if (!m) return null
    return { whole: t ? m[1].split(t).join("") : m[1], frac: m[2] ?? "" }
  }
  const m = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(num)
  if (!m) return null
  if (m[2] !== undefined && m[2].length === 3) return "ambiguous"
  return { whole: m[1], frac: m[2] ?? "" }
}

/**
 * Parses "1,5 kg", "250g", "12.5 cm" into a canonical unit value with at
 * most 3 decimals (half-up rounding, bigint), reading separators from
 * `format`. Returns null when the text is not a single number with a known
 * unit, and "ambiguous" when the separator cannot be decided without config.
 */
export function convertQuantity(
  text: string,
  unitHint?: string,
  format?: NumberFormat
): { value: string; unit: Unit } | "ambiguous" | null {
  const m = /^([0-9][0-9., ]{0,14}?)\s*([A-Za-z]{1,2})?$/.exec(text.trim())
  if (!m) return null
  const word = (m[2] ?? unitHint ?? "").toLowerCase()
  const u = Object.prototype.hasOwnProperty.call(UNITS, word)
    ? UNITS[word]
    : undefined
  if (!u) return null
  const parts = splitNumber(m[1].trim(), format)
  if (parts === null || parts === "ambiguous") return parts
  const { whole: w, frac } = parts
  if (w.length > 9) return null
  // value = whole.frac × 10^exp, kept as an integer of thousandths.
  let scaled = BigInt(w + frac)
  const exp = u.exp + 3 - frac.length
  if (exp >= 0) scaled *= 10n ** BigInt(exp)
  else {
    const div = 10n ** BigInt(-exp)
    scaled = (scaled * 2n + div) / (div * 2n)
  }
  const whole = scaled / 1000n
  const rest = scaled % 1000n
  const value =
    rest === 0n
      ? `${whole}`
      : `${whole}.${rest.toString().padStart(3, "0").replace(/0+$/, "")}`
  return { value, unit: u.unit }
}

export type AttributeOptions = {
  /** Supplier number format for raw attribute text (MappingConfig separators). */
  format?: NumberFormat
  /**
   * Re-validating canonical attributes: only a value with its own `unit` is
   * (re)converted, with canonical `.` decimals; text is never parsed again.
   */
  canonical?: boolean
}

/** Keys whose values may carry a unit: the measure keys and `spec:*`. */
const takesUnit = (key: string) =>
  Object.prototype.hasOwnProperty.call(KEY_UNIT, key) || key.startsWith("spec:")

export function normaliseAttributes(
  input: RawAttribute[],
  configured: Record<string, string> = {},
  opts: AttributeOptions = {}
): { attributes: Attribute[]; warnings: string[] } {
  const warnings: string[] = []
  if (!Array.isArray(input))
    throw new NormaliseError("schema_invalid", "attributes must be a list")
  if (input.length > MAX_ATTRIBUTES)
    throw new NormaliseError(
      "too_long",
      `more than ${MAX_ATTRIBUTES} attributes`
    )
  const out: Attribute[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    if (
      !raw ||
      typeof raw.name !== "string" ||
      typeof raw.value !== "string" ||
      (raw.unit !== undefined && typeof raw.unit !== "string")
    )
      throw new NormaliseError(
        "schema_invalid",
        "attribute needs a name and a text value"
      )
    const name = normaliseText(raw.name, { max: 100 }).value
    const text = normaliseText(raw.value, { max: TEXT_LIMITS.attribute })
    if (!name || !text.value) {
      warnings.push("empty_attribute")
      continue
    }
    if (text.warnings.includes("truncated"))
      warnings.push("attribute_truncated")
    const key = attributeKey(name, configured)
    const original = boundedOriginal(
      typeof raw.original === "string"
        ? raw.original
        : raw.unit
          ? `${raw.value} ${raw.unit}`
          : raw.value
    )
    const wantUnit = Object.prototype.hasOwnProperty.call(KEY_UNIT, key)
      ? KEY_UNIT[key]
      : undefined
    let conv: ReturnType<typeof convertQuantity> = null
    if (takesUnit(key)) {
      conv = opts.canonical
        ? raw.unit
          ? convertQuantity(text.value, raw.unit, CANONICAL_NUMBER)
          : null
        : convertQuantity(text.value, raw.unit, opts.format)
    }
    if (conv === "ambiguous") warnings.push("attribute_number_ambiguous")
    let attr: Attribute
    if (conv && conv !== "ambiguous" && (!wantUnit || wantUnit === conv.unit)) {
      attr = { key, value: conv.value, unit: conv.unit, original }
    } else {
      if (wantUnit && conv && conv !== "ambiguous")
        warnings.push("attribute_unit_mismatch")
      attr = { key, value: text.value, original }
    }
    const id = `${attr.key}\u0000${attr.value}\u0000${attr.unit ?? ""}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(attr)
  }
  return { attributes: out, warnings }
}
