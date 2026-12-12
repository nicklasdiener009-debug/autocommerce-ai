import { z } from "@medusajs/framework/zod"

/**
 * Canonical catalogue feed `autocommerce.catalogue.v1`
 * (docs/architecture/catalogue-import.md section 3). CSV input is converted to
 * this shape first, so both formats share one rule set.
 */
export const FEED_FORMAT = "autocommerce.catalogue.v1"
export const LOCALES = ["de-DE", "nl-NL"] as const
export type Locale = (typeof LOCALES)[number]
export const BASE_LOCALE = "de-DE" as const

export const LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  products: 1000,
  variantsPerProduct: 100,
  variantsTotal: 5000,
  images: 10,
  options: 3,
  optionValues: 50,
} as const

export const SOURCE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/
export const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
export const HANDLE = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const AMOUNT = /^\d{1,6}(\.\d{1,2})?$/
export const MAX_AMOUNT = 100000
export const LOCAL_IMAGE = /^\/demo\/[A-Za-z0-9._-]+\.svg$/
export const REMOTE_IMAGE_EXT = /\.(jpe?g|png|webp|avif)$/i

/** Printable text without control characters (newlines allowed if `multiline`). */
const text = (min: number, max: number, multiline = false) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine(
      (s) =>
        !(
          multiline
            ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
            : /[\u0000-\u001F\u007F]/
        ).test(s),
      { message: "contains control characters" }
    )

/**
 * Profiles: `feed` is the operator feed of section 3 (unchanged). `supplier`
 * is used only by the supplier pipeline (catalogue-import.md section 10,
 * v1.4): prices, stock, images, descriptions and Dutch labels are optional,
 * because supplier cost never becomes a selling price, stock belongs to the
 * stock domain and nothing is invented or machine-translated.
 */
export type ImportProfile = "feed" | "supplier"

function makeProductSchema(supplier: boolean) {
  const contentSchema = z.strictObject({
    title: text(1, 200),
    subtitle: text(0, 200).optional(),
    description: supplier
      ? text(1, 5000, true).optional()
      : text(1, 5000, true),
  })
  const localized = z.strictObject({
    "de-DE": text(1, 100),
    "nl-NL": supplier ? text(1, 100).optional() : text(1, 100),
  })
  const priceSchema = z.strictObject({
    currency: z.string(),
    amount: z.string(),
  })
  const variantSchema = z.strictObject({
    external_id: z.string().regex(EXTERNAL_ID, "invalid external id"),
    sku: z.string().regex(SKU, "invalid SKU"),
    title: localized,
    options: z.record(z.string(), z.string()),
    prices: z
      .array(priceSchema)
      .min(supplier ? 0 : 1)
      .max(5),
    stock: supplier
      ? z.number().int().min(0).max(1_000_000).optional()
      : z.number().int().min(0).max(1_000_000),
  })
  const optionSchema = z.strictObject({
    title: localized,
    values: z.array(localized).min(1).max(LIMITS.optionValues),
  })
  return z.strictObject({
    external_id: z.string().regex(EXTERNAL_ID, "invalid external id"),
    handle: z.string().max(100).regex(HANDLE, "invalid handle").optional(),
    /** Optional: on create a missing status means draft; on update, keep current. */
    status: z.enum(["draft", "published"]).optional(),
    category: z.string().max(100).regex(HANDLE, "invalid category").optional(),
    images: z
      .array(z.string().max(500))
      .min(supplier ? 0 : 1)
      .max(LIMITS.images),
    /** Optional alt text per image, same order as images (F-16); blank or missing falls back to the title. */
    image_alts: z.array(z.string().max(125)).max(LIMITS.images).optional(),
    content: z.strictObject({
      "de-DE": contentSchema,
      "nl-NL": contentSchema.optional(),
    }),
    options: z.array(optionSchema).min(1).max(LIMITS.options),
    variants: z.array(variantSchema).min(1).max(LIMITS.variantsPerProduct),
  })
}

export const productSchema = makeProductSchema(false)
export const supplierProductSchema = makeProductSchema(true)

export const sourceSchema = z.strictObject({
  id: z.string().regex(SOURCE_ID, "invalid source id"),
  name: text(0, 120).optional(),
})

/** The envelope; products are validated one by one (per-record errors). */
export const feedEnvelopeSchema = z.strictObject({
  format: z.literal(FEED_FORMAT),
  source: sourceSchema,
  products: z.array(z.unknown()).max(LIMITS.products),
})

/** Supplier-profile output is the wider type; feed products always fit it. */
export type FeedProduct = z.output<typeof supplierProductSchema>
export type FeedVariant = FeedProduct["variants"][number]
export type FeedSource = z.output<typeof sourceSchema>

export type RecordError = {
  /** Product external id when known, else `#<index>`. */
  external_id: string
  path: string
  code: string
  message: string
}
