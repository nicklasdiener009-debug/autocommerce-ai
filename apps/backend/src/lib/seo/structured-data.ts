import { z } from "@medusajs/framework/zod"
import { normaliseUrl, parseUrl } from "./canonical"
import { finding, normaliseText, type Finding } from "./types"

/**
 * JSON-LD Product (section 8.2): built only from facts that exist, and
 * validated against those facts. Ratings and reviews are never emitted (the
 * platform holds none it has verified), availability only when the stock fact
 * is verified, and the price only from the backend price in minor units.
 */

/**
 * Minor-unit exponents for formatting prices. A local copy of the table in
 * commerce-operations.md 9.1 (owned by AG-012-01 in `src/lib/currency/`);
 * the lead may switch this to that module at integration.
 */
const EXPONENT: Readonly<Record<string, number>> = {
  eur: 2,
  gbp: 2,
  sek: 2,
  pln: 2,
  chf: 2,
  jpy: 0,
}

export type ProductFacts = {
  product_id: string
  name: string
  description?: string | null
  url: string
  images?: string[]
  sku?: string | null
  gtin?: string | null
  brand?: string | null
  price?: { amount_minor: number; currency: string } | null
  /** Included only when `verified` is true. */
  availability?: {
    state: "in_stock" | "out_of_stock"
    verified: boolean
  } | null
}

function cur(currency: string): string {
  return currency.trim().toLowerCase()
}

export function formatPrice(
  amount_minor: number,
  currency: string
): string | null {
  const exp = EXPONENT[cur(currency)]
  if (
    exp === undefined ||
    !Number.isSafeInteger(amount_minor) ||
    amount_minor < 0
  ) {
    return null
  }
  if (exp === 0) {
    return String(amount_minor)
  }
  const s = String(amount_minor).padStart(exp + 1, "0")
  return `${s.slice(0, -exp)}.${s.slice(-exp)}`
}

/**
 * Parses a decimal price ("19.9", "19.90", 19.9) into minor units, exactly
 * (no floating-point arithmetic). Null when it is not a plain non-negative
 * decimal or has more decimals than the currency allows (non-zero ones).
 */
export function parsePriceToMinor(
  value: string | number,
  currency: string
): number | null {
  const exp = EXPONENT[cur(currency)]
  const text =
    typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : ""
      : value.trim()
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (exp === undefined || !m) {
    return null
  }
  const fraction = (m[2] ?? "").replace(/0+$/, "")
  if (fraction.length > exp) {
    return null
  }
  const minor = Number(m[1] + fraction.padEnd(exp, "0"))
  return Number.isSafeInteger(minor) ? minor : null
}

const GTIN = /^(\d{8}|\d{12}|\d{13}|\d{14})$/

/** GS1 check digit. */
export function validGtin(value: string): boolean {
  if (!GTIN.test(value)) {
    return false
  }
  const digits = Array.from(value, Number)
  const check = digits.pop()!
  const sum = digits
    .reverse()
    .reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}

const AVAILABILITY = {
  in_stock: "https://schema.org/InStock",
  out_of_stock: "https://schema.org/OutOfStock",
} as const

function httpsUrl(value: string): boolean {
  const u = parseUrl(value)
  return !!u && u.protocol === "https:" && !u.username && !u.password
}

/** Builds the JSON-LD object, leaving out every fact that is missing or not usable. */
export function buildProductJsonLd(
  facts: ProductFacts
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: normaliseText(facts.name),
    url: facts.url,
  }
  const description = normaliseText(facts.description)
  if (description) {
    out.description = description
  }
  const images = (facts.images ?? []).filter(httpsUrl)
  if (images.length) {
    out.image = images
  }
  if (facts.sku?.trim()) {
    out.sku = facts.sku.trim()
  }
  if (facts.gtin && validGtin(facts.gtin)) {
    out.gtin = facts.gtin
  }
  if (facts.brand?.trim()) {
    out.brand = { "@type": "Brand", name: facts.brand.trim() }
  }
  const price = facts.price
    ? formatPrice(facts.price.amount_minor, facts.price.currency)
    : null
  if (facts.price && price !== null) {
    const offer: Record<string, unknown> = {
      "@type": "Offer",
      price,
      priceCurrency: cur(facts.price.currency).toUpperCase(),
      url: facts.url,
    }
    if (facts.availability?.verified) {
      offer.availability = AVAILABILITY[facts.availability.state]
    }
    out.offers = offer
  }
  return out
}

/**
 * Serialises JSON-LD for an inline <script type="application/ld+json"> tag.
 * Product text is untrusted: "<" and the JS line separators are escaped so
 * "</script>" or "<!--" in a name can never end the script block.
 */
export function serializeJsonLd(value: Record<string, unknown>): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

const offerSchema = z.looseObject({
  "@type": z.literal("Offer"),
  price: z.union([z.string(), z.number()]),
  priceCurrency: z.string(),
  availability: z.string().optional(),
  url: z.string().optional(),
})

const productSchema = z.looseObject({
  "@context": z.union([
    z.literal("https://schema.org"),
    z.literal("http://schema.org"),
  ]),
  "@type": z.literal("Product"),
  name: z.string(),
  url: z.string().optional(),
  image: z.union([z.string(), z.array(z.string())]).optional(),
  description: z.string().optional(),
  sku: z.string().optional(),
  gtin: z.string().optional(),
  brand: z.union([z.string(), z.looseObject({ name: z.string() })]).optional(),
  offers: z.union([offerSchema, z.array(offerSchema)]).optional(),
})

/** Keys that would claim facts the platform does not hold. */
const UNVERIFIED_KEYS = ["aggregateRating", "review", "reviews"] as const

/**
 * Validates an untrusted JSON-LD value (for example taken from a rendered
 * page) against the product facts.
 */
export function validateProductJsonLd(
  jsonld: unknown,
  facts: ProductFacts
): Finding[] {
  const subject = { type: "jsonld" as const, id: facts.product_id }
  const parsed = productSchema.safeParse(jsonld)
  if (!parsed.success) {
    return [
      finding(
        "jsonld_invalid",
        "error",
        subject,
        "JSON-LD is not a valid schema.org Product."
      ),
    ]
  }
  const p = parsed.data
  const out: Finding[] = []
  for (const key of UNVERIFIED_KEYS) {
    if (key in p) {
      out.push(
        finding(
          "jsonld_unverified_rating",
          "error",
          subject,
          `JSON-LD contains ${key}, which no verified fact supports.`,
          null,
          { key }
        )
      )
    }
  }
  if (!normaliseText(p.name)) {
    out.push(
      finding(
        "jsonld_missing_name",
        "error",
        subject,
        "JSON-LD has an empty name."
      )
    )
  } else if (normaliseText(p.name) !== normaliseText(facts.name)) {
    out.push(
      finding(
        "jsonld_name_mismatch",
        "warning",
        subject,
        "JSON-LD name differs from the product name."
      )
    )
  }
  if (p.url !== undefined && normaliseUrl(p.url) !== normaliseUrl(facts.url)) {
    out.push(
      finding(
        "jsonld_url_mismatch",
        "warning",
        subject,
        "JSON-LD url differs from the product URL."
      )
    )
  }
  const images =
    p.image === undefined ? [] : Array.isArray(p.image) ? p.image : [p.image]
  if (images.length === 0) {
    out.push(
      finding(
        "jsonld_image_missing",
        "warning",
        subject,
        "JSON-LD has no image."
      )
    )
  }
  if (images.some((i) => !httpsUrl(i))) {
    out.push(
      finding(
        "jsonld_image_not_https",
        "warning",
        subject,
        "A JSON-LD image is not an https URL."
      )
    )
  }
  if (p.gtin !== undefined && (!validGtin(p.gtin) || p.gtin !== facts.gtin)) {
    out.push(
      finding(
        "jsonld_gtin_unverified",
        "error",
        subject,
        "JSON-LD gtin is invalid or not the product's gtin."
      )
    )
  }
  if (p.sku !== undefined && p.sku.trim() !== (facts.sku ?? "").trim()) {
    out.push(
      finding(
        "jsonld_sku_mismatch",
        "error",
        subject,
        "JSON-LD sku is not the product's sku."
      )
    )
  }
  if (p.brand !== undefined) {
    const brand = typeof p.brand === "string" ? p.brand : p.brand.name
    if (normaliseText(brand) !== normaliseText(facts.brand)) {
      out.push(
        finding(
          "jsonld_brand_mismatch",
          "error",
          subject,
          "JSON-LD brand is not the product's brand."
        )
      )
    }
  }
  const offers =
    p.offers === undefined
      ? []
      : Array.isArray(p.offers)
        ? p.offers
        : [p.offers]
  if (offers.length === 0) {
    out.push(
      finding("jsonld_offer_missing", "info", subject, "JSON-LD has no offer.")
    )
  }
  const expectedPrice = facts.price
    ? formatPrice(facts.price.amount_minor, facts.price.currency)
    : null
  for (const o of offers) {
    if (expectedPrice === null) {
      out.push(
        finding(
          "jsonld_price_unverified",
          "error",
          subject,
          "JSON-LD states a price but the product has no backend price."
        )
      )
      continue
    }
    const currencyMatches = cur(o.priceCurrency) === cur(facts.price!.currency)
    // Compared as exact minor units (review L5): "19.9" equals "19.90".
    if (
      currencyMatches &&
      parsePriceToMinor(o.price, facts.price!.currency) !==
        facts.price!.amount_minor
    ) {
      out.push(
        finding(
          "jsonld_price_mismatch",
          "error",
          subject,
          "JSON-LD price differs from the backend price.",
          null,
          { expected: expectedPrice }
        )
      )
    }
    if (!currencyMatches) {
      out.push(
        finding(
          "jsonld_currency_mismatch",
          "error",
          subject,
          "JSON-LD currency differs from the backend currency."
        )
      )
    }
    if (o.availability !== undefined) {
      const verified = facts.availability?.verified
        ? AVAILABILITY[facts.availability.state]
        : null
      if (o.availability !== verified) {
        out.push(
          finding(
            "jsonld_unverified_availability",
            "error",
            subject,
            "JSON-LD availability is not a verified stock fact."
          )
        )
      }
    }
  }
  return out
}
