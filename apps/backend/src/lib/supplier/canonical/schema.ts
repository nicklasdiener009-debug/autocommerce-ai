import { z } from "@medusajs/framework/zod"
import { EXTERNAL_RECORD_ID, SUPPLIER_ID } from "../contract"
import { STOCK_STATES } from "../normalise/stock"
import { MAX_RAW_TEXT } from "../normalise/text"

/**
 * Strict shape of the canonical records (contract.ts, supplier-pipeline.md
 * section 4). Unknown fields are errors. Shape only: value rules (text,
 * money, GTIN, stock, images) are applied by validate.ts with the pure
 * normalisers, so a connector's mapper and this validator share one rule set.
 */

export const LOCALES = ["de-DE", "nl-NL"] as const
export const BASE_LOCALE = "de-DE" as const
export const SEQUENCE = /^[A-Za-z0-9._:-]{1,64}$/
export const LIMITS = {
  variants: 100,
  images: 10,
  imagesRaw: 50,
  options: 3,
  attributes: 100,
} as const

const rawText = z.string().max(MAX_RAW_TEXT)
const isoTime = z.iso.datetime({ offset: true })
const id = z.string().max(200)
const moneySchema = z.strictObject({
  currency: z.string().max(10),
  amount_minor: z.string().max(30),
})
const attributeSchema = z.strictObject({
  key: z.string().max(200),
  value: rawText,
  unit: z.string().max(10).optional(),
  original: z.string().max(MAX_RAW_TEXT),
})
const contentSchema = z.strictObject({
  title: rawText,
  subtitle: rawText.optional(),
  description: rawText.optional(),
})
/** Locale tag such as `de-DE`; locales other than de-DE/nl-NL are dropped by validate.ts (AG8-06). */
export const LOCALE_TAG = /^[a-z]{2,3}-[A-Z]{2}$/
const localeRecord = <T extends z.ZodTypeAny>(v: T) =>
  z
    .record(z.string().regex(LOCALE_TAG), v)
    .refine((r) => Object.keys(r).length <= 10, { message: "too many locales" })

export const FIELD_GROUPS = [
  "identity",
  "content",
  "attributes",
  "images",
  "category",
  "cost",
  "rrp",
  "stock",
  "shipping",
] as const

export const provenanceSchema = z.strictObject({
  supplier_id: z.string().regex(SUPPLIER_ID),
  external_record_id: z.string().max(64),
  source_path: z.string().max(200),
  run_id: z.string().min(1).max(100),
  observed_at: isoTime,
  source_updated_at: isoTime.optional(),
  status: z.enum(["valid", "normalised", "rejected"]),
  original: z.string().max(500).optional(),
})

export const variantSchema = z.strictObject({
  external_variant_id: id,
  sku: z.string().max(200).optional(),
  gtin: z.string().max(64).optional(),
  mpn: z.string().max(200).optional(),
  title: localeRecord(rawText).optional(),
  options: z.record(z.string().max(200), z.string().max(1000)).optional(),
  attributes: z.array(attributeSchema).max(LIMITS.attributes),
  cost: moneySchema.optional(),
  rrp: moneySchema.optional(),
  stock_state: z.enum(STOCK_STATES as [string, ...string[]]),
  quantity: z.number().optional(),
  raw_identifiers: z.record(z.string().max(40), z.string().max(200)).optional(),
})

export const productSchema = z.strictObject({
  supplier_id: z.string(),
  external_product_id: id,
  brand: z.string().max(1000).optional(),
  manufacturer: z.string().max(1000).optional(),
  category_ref: z.string().max(1000).optional(),
  content: localeRecord(contentSchema),
  attributes: z.array(attributeSchema).max(LIMITS.attributes),
  images: z.array(z.string().max(2000)).max(LIMITS.imagesRaw),
  shipping: z
    .strictObject({
      weight_g: z.number().int().min(0).max(10_000_000).optional(),
      lead_time_days: z.number().int().min(0).max(365).optional(),
      origin_country: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .optional(),
    })
    .optional(),
  variants: z.array(variantSchema).min(1).max(LIMITS.variants),
  source_updated_at: isoTime.optional(),
  source_sequence: z.string().regex(SEQUENCE).optional(),
  observed_at: isoTime,
  run_id: z.string().min(1).max(100),
  provenance: z.partialRecord(z.enum(FIELD_GROUPS), provenanceSchema),
})

const observationBase = {
  supplier_id: z.string(),
  external_variant_id: id,
  source_updated_at: isoTime.optional(),
  source_sequence: z.string().regex(SEQUENCE).optional(),
  observed_at: isoTime,
  run_id: z.string().min(1).max(100),
}

export const stockObservationSchema = z.strictObject({
  ...observationBase,
  stock_state: z.enum(STOCK_STATES as [string, ...string[]]),
  quantity: z.number().optional(),
})

export const costObservationSchema = z.strictObject({
  ...observationBase,
  cost: moneySchema,
  rrp: moneySchema.optional(),
  cost_includes_vat: z.boolean(),
})

export { EXTERNAL_RECORD_ID, SUPPLIER_ID }
