import { createHash } from "node:crypto"
import type {
  CanonicalProduct,
  FieldGroup,
  FieldProvenance,
  QuarantineCode,
  SupplierId,
} from "../contract"
import { SUPPLIER_SOURCE_PREFIX } from "../../../modules/catalogue-import/lib/validate"

/**
 * Canonical product → `autocommerce.catalogue.v1` product (supplier profile,
 * catalogue-import.md section 10). Pure. Never emits a selling price or
 * stock: supplier cost is not a selling price, and stock is the stock
 * domain's. Never sets a status: publishing stays manual.
 */

/**
 * Catalogue source ID of a supplier: always `sup-<supplier id>`, derived in
 * code and never taken from feed input (supplier-pipeline.md section 2, v1.3).
 */
export const supplierSourceId = (supplierId: SupplierId) =>
  `${SUPPLIER_SOURCE_PREFIX}${supplierId}`

export const FEED_FORMAT = "autocommerce.catalogue.v1"
const HANDLE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_OPTION_VALUES = 50
/** Technical option for products whose variants name no options (Medusa needs one). */
export const DEFAULT_OPTION = {
  "de-DE": "Variante",
  "nl-NL": "Variant",
} as const

/** Field groups the catalogue run is responsible for (cost, rrp, stock: AG-004-05). */
export const CATALOGUE_GROUPS: readonly FieldGroup[] = [
  "identity",
  "content",
  "attributes",
  "images",
  "category",
  "shipping",
]

export class MappingError extends Error {
  constructor(
    readonly code: QuarantineCode,
    readonly path: string,
    message: string
  ) {
    super(message)
    this.name = "MappingError"
  }
}

/**
 * Deterministic SKU for a variant the supplier sent without one:
 * `<supplier>-<variant id>` with `:` written as `_` (injective, `_` is not
 * allowed in external IDs), or a hash form when that would exceed 64.
 */
export function derivedSku(
  supplierId: string,
  externalVariantId: string
): string {
  const plain = `${supplierId}-${externalVariantId.replace(/:/g, "_")}`
  if (plain.length <= 64) return plain
  const h = createHash("sha256").update(externalVariantId, "utf8").digest("hex")
  return `${supplierId}-h${h.slice(0, 20)}`
}

type Localised = { "de-DE": string; "nl-NL"?: string }

export type FeedProductOut = {
  external_id: string
  category?: string
  images: string[]
  content: Record<
    string,
    { title: string; subtitle?: string; description?: string }
  >
  options: { title: Localised; values: Localised[] }[]
  variants: {
    external_id: string
    sku: string
    title: Localised
    options: Record<string, string>
    prices: never[]
  }[]
}

export function toFeedProduct(
  p: CanonicalProduct,
  opts: { categories?: readonly string[] } = {}
): { product: FeedProductOut; warnings: string[] } {
  const warnings: string[] = []
  const de = p.content["de-DE"]
  if (!de)
    throw new MappingError(
      "missing_base_locale",
      "content.de-DE",
      "German base content is required"
    )
  const content: FeedProductOut["content"] = {}
  for (const l of ["de-DE", "nl-NL"] as const) {
    const c = p.content[l]
    if (c)
      content[l] = {
        title: c.title,
        ...(c.subtitle ? { subtitle: c.subtitle } : {}),
        ...(c.description ? { description: c.description } : {}),
      }
  }

  const names = Object.keys(p.variants[0]?.options ?? {})
  let options: FeedProductOut["options"]
  let optionsOf: (
    v: CanonicalProduct["variants"][number]
  ) => Record<string, string>
  if (!names.length) {
    if (p.variants.length > MAX_OPTION_VALUES)
      throw new MappingError(
        "schema_invalid",
        "variants",
        `more than ${MAX_OPTION_VALUES} variants without options`
      )
    options = [
      {
        title: { ...DEFAULT_OPTION },
        values: p.variants.map((v) => ({
          "de-DE": v.external_variant_id,
          "nl-NL": v.external_variant_id,
        })),
      },
    ]
    optionsOf = (v) => ({ [DEFAULT_OPTION["de-DE"]]: v.external_variant_id })
  } else {
    options = names.map((name) => {
      const values = [...new Set(p.variants.map((v) => v.options![name]))]
      if (values.length > MAX_OPTION_VALUES)
        throw new MappingError(
          "schema_invalid",
          "variants.options",
          `option has more than ${MAX_OPTION_VALUES} values`
        )
      return {
        title: { "de-DE": name },
        values: values.map((v) => ({ "de-DE": v })),
      }
    })
    optionsOf = (v) => ({ ...v.options })
  }

  const variants = p.variants.map((v) => {
    const opt = optionsOf(v)
    const titleDe =
      v.title?.["de-DE"] ??
      (names.length
        ? names.map((n) => opt[n]).join(" / ")
        : v.external_variant_id)
    const title: Localised = { "de-DE": titleDe.slice(0, 100) }
    if (v.title?.["nl-NL"]) title["nl-NL"] = v.title["nl-NL"]
    if (!v.sku) warnings.push(`variant ${v.external_variant_id}: sku_derived`)
    return {
      external_id: v.external_variant_id,
      sku: v.sku ?? derivedSku(p.supplier_id, v.external_variant_id),
      title,
      options: opt,
      prices: [] as never[],
    }
  })

  const product: FeedProductOut = {
    external_id: p.external_product_id,
    images: [...p.images],
    content,
    options,
    variants,
  }
  if (p.category_ref) {
    if (
      HANDLE.test(p.category_ref) &&
      (opts.categories ?? []).includes(p.category_ref)
    )
      product.category = p.category_ref
    else warnings.push("category_unmapped")
  }
  return { product, warnings }
}

/** Source data with no place in Medusa, kept on the link row. */
export function linkData(p: CanonicalProduct) {
  return {
    brand: p.brand ?? null,
    manufacturer: p.manufacturer ?? null,
    category_ref: p.category_ref ?? null,
    attributes: p.attributes,
    shipping: p.shipping ?? null,
    variants: p.variants.map((v) => ({
      external_variant_id: v.external_variant_id,
      sku: v.sku ?? null,
      gtin: v.gtin ?? null,
      mpn: v.mpn ?? null,
      options: v.options ?? null,
      attributes: v.attributes,
      raw_identifiers: v.raw_identifiers ?? null,
    })),
  }
}

const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v as object)
          .sort()
          .filter((k) => (v as any)[k] !== undefined)
          .map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`)
          .join(",")}}`
      : JSON.stringify(v)

/** sha256 of the catalogue-relevant normalised record (no times, runs, cost or stock). */
export function contentHash(p: CanonicalProduct): string {
  const { product } = toFeedProduct(p, {
    categories: p.category_ref ? [p.category_ref] : [],
  })
  return createHash("sha256")
    .update(stable({ product, data: linkData(p) }), "utf8")
    .digest("hex")
}

/**
 * Provenance per catalogue field group. Keeps what the connector reported;
 * a group with data but no connector provenance is recorded with
 * `source_path: "unreported"`, never a vague origin such as "AI generated".
 */
export function catalogueProvenance(
  p: CanonicalProduct
): Partial<Record<FieldGroup, FieldProvenance>> {
  const present: Record<string, boolean> = {
    identity: true,
    content: true,
    attributes:
      p.attributes.length > 0 ||
      p.variants.some((v) => v.attributes.length > 0),
    images: p.images.length > 0,
    category: !!p.category_ref,
    shipping: !!p.shipping,
  }
  const out: Partial<Record<FieldGroup, FieldProvenance>> = {}
  for (const g of CATALOGUE_GROUPS) {
    if (!present[g]) continue
    out[g] = p.provenance[g]
      ? { ...p.provenance[g]!, run_id: p.provenance[g]!.run_id || p.run_id }
      : {
          supplier_id: p.supplier_id,
          external_record_id: p.external_product_id,
          source_path: "unreported",
          run_id: p.run_id,
          observed_at: p.observed_at,
          ...(p.source_updated_at
            ? { source_updated_at: p.source_updated_at }
            : {}),
          status: "valid",
        }
  }
  return out
}
