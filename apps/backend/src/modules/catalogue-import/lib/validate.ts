import { randomBytes } from "node:crypto"
import type { ParsedFeed } from "./parse"
import { gpsrRequired } from "../../../lib/product-safety"
import { productGaps } from "../../../lib/catalogue/product-gates"
import {
  AMOUNT,
  BASE_LOCALE,
  feedEnvelopeSchema,
  LIMITS,
  LOCAL_IMAGE,
  MAX_AMOUNT,
  productSchema,
  REMOTE_IMAGE_EXT,
  supplierProductSchema,
  type ImportProfile,
  type FeedProduct,
  type FeedSource,
  type RecordError,
} from "./schema"
import { FeedParseError } from "./parse"

import { SUPPLIER_SOURCE_PREFIX } from "../../../lib/supplier/source-id"

/** Catalogue source IDs of supplier runs: `sup-<supplier id>` (catalogue-import.md section 10). */
export { SUPPLIER_SOURCE_PREFIX }

/**
 * Validation step (catalogue-import.md sections 3 and 6.2): strict schema per
 * product, then business rules, then feed-wide duplicate checks. Each invalid
 * product is reported with its own errors; valid products continue.
 */

export type ValidProduct = {
  index: number
  product: FeedProduct
  /** Feed handle or the default `<title slug>-<random suffix>` (B127-07). */
  handle: string
}

export type InvalidProduct = {
  index: number
  external_id: string
  errors: RecordError[]
}

export type ValidatedFeed = {
  source: FeedSource
  valid: ValidProduct[]
  invalid: InvalidProduct[]
}

export type ValidateOptions = {
  /** Lower-case host names allowed for https images (CATALOGUE_IMAGE_HOSTS). */
  imageHosts: string[]
  /** `supplier` only from the supplier pipeline (section 10); default `feed`. */
  profile?: ImportProfile
}

export function parseImageHosts(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h))
}

/**
 * The handle an import used to give a product without a feed handle:
 * `imp-<source>-<supplier id slug>`. It put the supplier id in the public
 * URL (IR-W2-118 M1). Kept only so the handle migration can recognise it.
 */
export function legacyDefaultHandle(
  sourceId: string,
  externalId: string
): string {
  const slug = externalId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `imp-${sourceId}-${slug}`.slice(0, 100).replace(/-+$/, "")
}

const TITLE_SLUG_MAX = 60

/** A URL slug of a product title (German umlauts transliterated). */
export function titleSlug(title: string): string {
  const slug = title
    .replace(/ß/g, "ss")
    .replace(/[äÄ]/g, "ae")
    .replace(/[öÖ]/g, "oe")
    .replace(/[üÜ]/g, "ue")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TITLE_SLUG_MAX)
    .replace(/-+$/, "")
  return slug || "product"
}

/**
 * Default handle of a new product without a feed handle (B127-07): the title
 * slug and a random 8-hex suffix. Nothing in it is derived from the source
 * or the supplier id, so it cannot be mapped back to the supplier. The
 * handle is set on create only, so the suffix stays stable afterwards.
 */
export function defaultHandle(
  title: string,
  suffix: string = randomBytes(4).toString("hex")
): string {
  return `${titleSlug(title)}-${suffix}`
}

export function imageError(url: string, hosts: string[]): string | null {
  if (LOCAL_IMAGE.test(url)) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return "image must be a /demo/*.svg path or an https URL"
  }
  if (u.protocol !== "https:") return "image URL must use https"
  if (u.username || u.password) return "image URL must not contain credentials"
  if (u.search || u.hash) return "image URL must not have a query or fragment"
  if (u.port) return "image URL must not set a port"
  if (!hosts.includes(u.hostname.toLowerCase())) {
    return "image host is not in the allow-list"
  }
  if (!REMOTE_IMAGE_EXT.test(u.pathname)) {
    return "image must be .jpg, .jpeg, .png, .webp or .avif"
  }
  return null
}

export function validateFeed(
  parsed: ParsedFeed,
  options: ValidateOptions
): ValidatedFeed {
  const env = feedEnvelopeSchema.safeParse(parsed.envelope)
  if (!env.success) {
    const issue = env.error.issues[0]
    const path = issue.path.join(".")
    throw new FeedParseError({
      code: path.startsWith("products")
        ? "too_many_products"
        : "invalid_envelope",
      message: `${path || "feed"}: ${issue.message}`,
    })
  }
  const source = env.data.source
  const supplier = options.profile === "supplier"
  // Reserved supplier namespace (supplier-pipeline.md section 2, v1.3, M4):
  // operator feeds may not use `sup-…`, supplier runs must.
  if (supplier !== source.id.startsWith(SUPPLIER_SOURCE_PREFIX))
    throw new FeedParseError({
      code: "config_invalid",
      message: supplier
        ? `supplier catalogue source ids start with "${SUPPLIER_SOURCE_PREFIX}"`
        : `source ids starting with "${SUPPLIER_SOURCE_PREFIX}" are reserved for supplier catalogues`,
    })
  const schema = supplier ? supplierProductSchema : productSchema
  const valid: ValidProduct[] = []
  const invalid: InvalidProduct[] = []

  for (const item of parsed.items) {
    const errors: RecordError[] = [...item.errors]
    const err = (path: string, code: string, message: string) =>
      errors.push({ external_id: item.external_id, path, code, message })

    const res = schema.safeParse(item.raw)
    if (!res.success) {
      for (const issue of res.error.issues.slice(0, 20)) {
        err(issue.path.join("."), schemaCode(issue), issue.message)
      }
      invalid.push({ index: item.index, external_id: item.external_id, errors })
      continue
    }
    const p = res.data

    p.images.forEach((url, i) => {
      const e = imageError(url, options.imageHosts)
      if (e) err(`images.${i}`, "invalid_image", e)
    })
    if (supplier && p.status !== undefined) {
      err(
        "status",
        "unknown_field",
        "supplier catalogue runs never set a status (publishing stays manual)"
      )
    }
    if (p.status === "published" && gpsrRequired() && !p.safety) {
      err(
        "safety",
        "missing_field",
        "product safety information (GPSR Art. 19) is required to publish"
      )
    }
    if (p.status === "published") {
      // B184-05: one gate for listing and buying; the reason codes are shown
      // in the import report. GPSR keeps its own message above.
      const gaps = productGaps(
        {
          safety: p.safety,
          images: p.images,
          prices_minor: p.variants.map((v) =>
            v.prices.length === 1
              ? Math.round(Number(v.prices[0].amount) * 100)
              : null
          ),
        },
        { require_gpsr: false, require_origin: gpsrRequired() }
      )
      for (const g of gaps)
        err("publish", "publish_gate", `cannot publish: ${g}`)
    }
    if (p.status === "published" && !p.content["nl-NL"]) {
      err(
        "content.nl-NL",
        "missing_field",
        "Dutch content is required to publish"
      )
    }

    // Options: unique titles and values (by German label).
    const optionValues = new Map<string, Set<string>>()
    p.options.forEach((o, i) => {
      const title = o.title["de-DE"]
      if (optionValues.has(title)) {
        err(
          `options.${i}.title`,
          "duplicate_option",
          `option "${title}" appears twice`
        )
      }
      const values = new Set<string>()
      o.values.forEach((v, j) => {
        if (values.has(v["de-DE"])) {
          err(
            `options.${i}.values.${j}`,
            "duplicate_option_value",
            `value "${v["de-DE"]}" appears twice`
          )
        }
        values.add(v["de-DE"])
      })
      optionValues.set(title, values)
    })

    const variantIds = new Set<string>()
    const skus = new Set<string>()
    const combos = new Set<string>()
    p.variants.forEach((v, i) => {
      const at = `variants.${i}`
      if (variantIds.has(v.external_id)) {
        err(
          `${at}.external_id`,
          "duplicate_external_id",
          `variant external id ${v.external_id} appears twice`
        )
      }
      variantIds.add(v.external_id)
      if (skus.has(v.sku)) {
        err(`${at}.sku`, "duplicate_sku", `SKU ${v.sku} appears twice`)
      }
      skus.add(v.sku)

      const keys = Object.keys(v.options)
      for (const [title, values] of optionValues) {
        const value = v.options[title]
        if (value === undefined || value === "") {
          err(
            `${at}.options`,
            "invalid_variant",
            `missing value for option "${title}"`
          )
        } else if (!values.has(value)) {
          err(
            `${at}.options`,
            "invalid_variant",
            `"${value}" is not a value of option "${title}"`
          )
        }
      }
      for (const k of keys) {
        if (!optionValues.has(k)) {
          err(`${at}.options`, "invalid_variant", `unknown option "${k}"`)
        }
      }
      const combo = [...optionValues.keys()]
        .map((t) => v.options[t])
        .join("\u0000")
      if (combos.has(combo)) {
        err(
          `${at}.options`,
          "invalid_variant",
          "two variants have the same option values"
        )
      }
      combos.add(combo)

      if (v.prices.length !== 1 && !(supplier && v.prices.length === 0)) {
        err(
          `${at}.prices`,
          "invalid_price",
          "exactly one EUR price is required"
        )
      }
      v.prices.forEach((pr, j) => {
        if (pr.currency !== "eur") {
          err(
            `${at}.prices.${j}.currency`,
            "invalid_currency",
            "currency must be eur (the only configured market currency)"
          )
        }
        if (
          !AMOUNT.test(pr.amount) ||
          Number(pr.amount) <= 0 ||
          Number(pr.amount) > MAX_AMOUNT
        ) {
          err(
            `${at}.prices.${j}.amount`,
            "invalid_price",
            `amount must be a decimal string > 0 and <= ${MAX_AMOUNT} with at most 2 decimals`
          )
        }
      })
    })

    if (errors.length) {
      invalid.push({ index: item.index, external_id: p.external_id, errors })
      continue
    }
    valid.push({
      index: item.index,
      product: p,
      handle: p.handle ?? defaultHandle(p.content[BASE_LOCALE].title),
    })
  }

  // Feed-wide duplicates: every product involved becomes invalid.
  const total = valid.reduce((n, v) => n + v.product.variants.length, 0)
  if (total > LIMITS.variantsTotal) {
    throw new FeedParseError({
      code: "too_many_variants",
      message: `more than ${LIMITS.variantsTotal} variants`,
    })
  }
  const dupes = new Map<number, RecordError[]>()
  const mark = (
    vp: ValidProduct,
    code: string,
    path: string,
    message: string
  ) => {
    const list = dupes.get(vp.index) ?? []
    list.push({ external_id: vp.product.external_id, path, code, message })
    dupes.set(vp.index, list)
  }
  const byKey = (key: (vp: ValidProduct) => string[]) => {
    const seen = new Map<string, ValidProduct[]>()
    for (const vp of valid) {
      for (const k of new Set(key(vp))) {
        seen.set(k, [...(seen.get(k) ?? []), vp])
      }
    }
    return [...seen].filter(([, list]) => list.length > 1)
  }
  const invalidIds = new Set(invalid.map((i) => i.external_id))
  for (const vp of valid) {
    if (invalidIds.has(vp.product.external_id)) {
      mark(
        vp,
        "duplicate_external_id",
        "external_id",
        "external id appears more than once in the feed"
      )
    }
  }
  for (const [id, list] of byKey((vp) => [vp.product.external_id])) {
    list.forEach((vp) =>
      mark(
        vp,
        "duplicate_external_id",
        "external_id",
        `external id ${id} appears more than once in the feed`
      )
    )
  }
  for (const [sku, list] of byKey((vp) =>
    vp.product.variants.map((v) => v.sku)
  )) {
    list.forEach((vp) =>
      mark(
        vp,
        "duplicate_sku",
        "variants.sku",
        `SKU ${sku} is used by more than one product in the feed`
      )
    )
  }
  for (const [handle, list] of byKey((vp) => [vp.handle])) {
    list.forEach((vp) =>
      mark(
        vp,
        "duplicate_handle",
        "handle",
        `handle ${handle} is used by more than one product in the feed`
      )
    )
  }
  for (const [index, errors] of dupes) {
    const vp = valid.find((v) => v.index === index)!
    invalid.push({ index, external_id: vp.product.external_id, errors })
  }

  return {
    source,
    valid: valid.filter((v) => !dupes.has(v.index)),
    invalid: invalid.sort((a, b) => a.index - b.index),
  }
}

function schemaCode(issue: { code: string; path: PropertyKey[] }): string {
  const last = String(issue.path[issue.path.length - 1] ?? "")
  if (issue.code === "invalid_type" || issue.code === "too_small") {
    if (last === "stock") return "invalid_stock"
    return "missing_field"
  }
  if (issue.code === "unrecognized_keys") return "unknown_field"
  if (last === "sku") return "invalid_sku"
  if (last === "stock") return "invalid_stock"
  return "invalid_value"
}
