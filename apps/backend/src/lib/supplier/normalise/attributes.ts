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

/**
 * Parses "1,5 kg", "250g", "12.5 cm" into a canonical unit value with at
 * most 3 decimals (half-up rounding, bigint). Returns null when the text is
 * not a single number with a known unit.
 */
export function convertQuantity(
  text: string,
  unitHint?: string
): { value: string; unit: Unit } | null {
  const m = /^([0-9]{1,9})(?:[.,]([0-9]{1,6}))?\s*([A-Za-z]{1,2})?$/.exec(
    text.trim()
  )
  if (!m) return null
  const word = (m[3] ?? unitHint ?? "").toLowerCase()
  const u = Object.prototype.hasOwnProperty.call(UNITS, word)
    ? UNITS[word]
    : undefined
  if (!u) return null
  const frac = m[2] ?? ""
  // value = int.frac × 10^exp, kept as an integer of thousandths.
  let scaled = BigInt(m[1] + frac)
  let exp = u.exp + 3 - frac.length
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

export function normaliseAttributes(
  input: RawAttribute[],
  configured: Record<string, string> = {}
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
    const conv = convertQuantity(text.value, raw.unit)
    const wantUnit = Object.prototype.hasOwnProperty.call(KEY_UNIT, key)
      ? KEY_UNIT[key]
      : undefined
    let attr: Attribute
    if (conv && (!wantUnit || wantUnit === conv.unit)) {
      attr = { key, value: conv.value, unit: conv.unit, original }
    } else {
      if (wantUnit && conv) warnings.push("attribute_unit_mismatch")
      attr = { key, value: text.value, original }
    }
    const id = `${attr.key}\u0000${attr.value}\u0000${attr.unit ?? ""}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(attr)
  }
  return { attributes: out, warnings }
}
