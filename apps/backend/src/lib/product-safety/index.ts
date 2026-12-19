import { z } from "@medusajs/framework/zod"

/**
 * B162-04b: product safety information for online offers, Art. 19
 * Regulation (EU) 2023/988 (GPSR): manufacturer name and postal + electronic
 * address; if the manufacturer is outside the EU, the EU responsible person
 * (Art. 16(1) GPSR / Art. 4(1) Reg. (EU) 2019/1020); product identification
 * (picture, type, identifier: the product page already shows images, title
 * and SKU); warnings or safety information in the shop's language.
 * Stored on the Medusa product as metadata.ac_safety and shown on the
 * product page. Self-reviewed against official sources, not by a lawyer.
 */

export const EU_COUNTRIES = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
] as const

const clean = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\u0000-\u0008\u000b-\u001f<>]*$/, "invalid characters")

const party = z.strictObject({
  name: clean(1, 200),
  /** Postal address, one line. */
  address: clean(5, 500),
  /** Electronic address: e-mail or https contact page. */
  contact: clean(3, 300).refine(
    (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) || /^https:\/\/\S+$/.test(v),
    "contact must be an e-mail address or an https URL"
  ),
  country: z.string().regex(/^[A-Z]{2}$/, "ISO country code"),
})

export const productSafetySchema = z
  .strictObject({
    manufacturer: party,
    responsible_person: party.optional(),
    warnings: z
      .strictObject({
        "de-DE": clean(1, 2000).optional(),
        "nl-NL": clean(1, 2000).optional(),
      })
      .optional(),
  })
  .superRefine((s, ctx) => {
    const inEu = (c: string) => (EU_COUNTRIES as readonly string[]).includes(c)
    if (!inEu(s.manufacturer.country)) {
      if (!s.responsible_person) {
        ctx.addIssue({
          code: "custom",
          path: ["responsible_person"],
          message:
            "manufacturer outside the EU: an EU responsible person is required",
        })
      } else if (!inEu(s.responsible_person.country)) {
        ctx.addIssue({
          code: "custom",
          path: ["responsible_person", "country"],
          message: "the responsible person must be established in the EU",
        })
      }
    }
  })

export type ProductSafety = z.output<typeof productSafetySchema>

/**
 * Fail closed (B168-11): publishing and selling need safety information
 * unless CATALOGUE_GPSR_REQUIRED=0 is set explicitly (demo and test data).
 * B170-04: never off in production (NODE_ENV=production), whatever the switch.
 */
export function gpsrRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === "production") return true
  return env.CATALOGUE_GPSR_REQUIRED !== "0"
}

export type GpsrStatus = { ok: boolean; reasons: string[] }

/** Why a product's `ac_safety` metadata is not enough, as stable reason codes. */
export function gpsrStatus(safety: unknown): GpsrStatus {
  if (safety === undefined || safety === null) {
    return { ok: false, reasons: ["gpsr_missing"] }
  }
  const r = productSafetySchema.safeParse(safety)
  if (r.success) return { ok: true, reasons: [] }
  const reasons = [
    ...new Set(
      r.error.issues.map((i) => `gpsr_invalid:${i.path.join(".") || "root"}`)
    ),
  ]
  return { ok: false, reasons }
}

/** Optional feed columns (CSV) that carry the safety data. */
export const GPSR_COLUMNS = [
  "manufacturer_name",
  "manufacturer_address",
  "manufacturer_contact",
  "manufacturer_country",
  "eu_rp_name",
  "eu_rp_address",
  "eu_rp_contact",
  "eu_rp_country",
  "warning_de",
  "warning_nl",
] as const

/** Build the safety object from one feed row; undefined when no GPSR cell is filled. */
export function safetyFromRow(
  get: (name: (typeof GPSR_COLUMNS)[number]) => string
): unknown {
  const v = Object.fromEntries(GPSR_COLUMNS.map((c) => [c, get(c)]))
  if (GPSR_COLUMNS.every((c) => !v[c])) return undefined
  const rp =
    v.eu_rp_name || v.eu_rp_address || v.eu_rp_contact || v.eu_rp_country
  const w = { "de-DE": v.warning_de, "nl-NL": v.warning_nl }
  return {
    manufacturer: {
      name: v.manufacturer_name,
      address: v.manufacturer_address,
      contact: v.manufacturer_contact,
      country: v.manufacturer_country,
    },
    ...(rp
      ? {
          responsible_person: {
            name: v.eu_rp_name,
            address: v.eu_rp_address,
            contact: v.eu_rp_contact,
            country: v.eu_rp_country,
          },
        }
      : {}),
    ...(w["de-DE"] || w["nl-NL"]
      ? {
          warnings: {
            ...(w["de-DE"] ? { "de-DE": w["de-DE"] } : {}),
            ...(w["nl-NL"] ? { "nl-NL": w["nl-NL"] } : {}),
          },
        }
      : {}),
  }
}
