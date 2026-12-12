// SEO helpers (B113-02, B130-04): canonical/hreflang, robots policy and
// JSON-LD. Pure functions so they are testable without I/O.
// Launch gate (B130-04): one switch, STOREFRONT_INDEXING=on plus a valid
// STOREFRONT_PUBLIC_URL. Off (default, staging) = noindex everywhere, no
// canonical, no hreflang, no JSON-LD, robots.txt disallows all, empty sitemap.
import type { Metadata } from "next"
import { defaultLocale, localeTag, locales, type Locale } from "@/i18n/config"
import type { ProductView } from "./catalogue"

/** Public origin of this storefront deployment, without trailing slash. */
export function siteUrl(
  env: Record<string, string | undefined> = process.env
): string | null {
  const raw = env.STOREFRONT_PUBLIC_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * Search engines may index only when the owner switched indexing on and a
 * public URL is configured. Default is noindex (nothing is live yet).
 */
export function indexingEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.STOREFRONT_INDEXING === "on" && siteUrl(env) !== null
}

export const noindexRobots = { index: false, follow: false } as const

export function robotsFor(
  env: Record<string, string | undefined> = process.env
): NonNullable<Metadata["robots"]> {
  return indexingEnabled(env) ? { index: true, follow: true } : noindexRobots
}

/** Canonical + hreflang (nl, de, x-default) for a path below the locale. */
export function alternatesFor(
  locale: Locale,
  path: string,
  env: Record<string, string | undefined> = process.env
): Metadata["alternates"] {
  if (!indexingEnabled(env)) return undefined
  const suffix = path === "" || path === "/" ? "" : path
  const languages: Record<string, string> = {}
  for (const l of locales) languages[localeTag[l]] = `/${l}${suffix}`
  languages["x-default"] = `/${defaultLocale}${suffix}`
  return { canonical: `/${locale}${suffix}`, languages }
}

/** schema.org Product JSON-LD with price and availability per offer. */
export function productJsonLd(
  product: ProductView,
  locale: Locale,
  env: Record<string, string | undefined> = process.env
): Record<string, unknown> | null {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return null
  const offers = product.variants
    .filter((v) => v.price)
    .map((v) => ({
      "@type": "Offer",
      price: v.price!.amount.toFixed(2),
      priceCurrency: v.price!.currencyCode.toUpperCase(),
      availability: v.available
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      url: `${origin}/${locale}/products/${product.handle}`,
    }))
  if (offers.length === 0) return null
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    description: product.description,
    image: product.images.map((src) =>
      src.startsWith("/") ? `${origin}${src}` : src
    ),
    inLanguage: localeTag[locale],
    offers,
  }
}

/** schema.org Organization JSON-LD for the home page of this store. */
export function organizationJsonLd(
  name: string,
  env: Record<string, string | undefined> = process.env
): Record<string, unknown> | null {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return null
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name,
    url: origin,
  }
}

/**
 * JSON for a script tag: `<` is escaped so a title cannot close the tag, and
 * U+2028/U+2029 so old parsers cannot break the line (as B128-04's
 * serializeJsonLd).
 */
export function jsonLdString(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}
