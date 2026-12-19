// Technical SEO helpers (AG-013-08). Pure functions plus two env reads, so they
// are testable without a server. One storefront serves one market per locale
// (nl = Netherlands, de = Germany), so "per store" means per locale here.
import { localeTag, locales, type Locale } from "@/i18n/config"
import { legalPages } from "@/lib/legal"
import type { ProductView } from "./catalogue"

/** Paths that must never be indexed, relative to the locale prefix. */
export const privatePaths = [
  "/cart",
  "/checkout",
  "/order",
  "/account",
] as const

/**
 * Public origin used for canonical URLs, hreflang, sitemap and JSON-LD. Only an
 * https origin (or http on localhost) is accepted; anything else is "unset".
 */
export function siteUrl(
  env: Record<string, string | undefined> = process.env
): string | null {
  const raw = env.STOREFRONT_SITE_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
    if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
      return null
    if (url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * Search engines may index only when the owner has switched it on and the
 * public origin is known. Default off: this is a demo shop (banner, test
 * payments) and must stay out of the index until a real store launches.
 */
export function indexingEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (isStagingEnv(env)) return false
  return env.STOREFRONT_INDEXING === "1" && siteUrl(env) !== null
}

/** A staging or test environment is never indexable, whatever the switch says. */
export function isStagingEnv(
  env: Record<string, string | undefined> = process.env
): boolean {
  const label = env.AC_ENVIRONMENT?.trim().toLowerCase()
  return label === "staging" || label === "test" || label === "development"
}

/** Robots meta for a public page: indexable only when indexing is enabled. */
export function publicRobots(
  env: Record<string, string | undefined> = process.env
) {
  return indexingEnabled(env)
    ? { index: true, follow: true }
    : { index: false, follow: false }
}

/** Robots meta for cart, checkout, order and account pages: never indexed. */
export const privateRobots = { index: false, follow: false } as const

/** Absolute URL for a path under the site origin, or null when unset. */
export function absoluteUrl(
  path: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  const origin = siteUrl(env)
  return origin ? `${origin}${path}` : null
}

/**
 * Canonical plus hreflang for a page. `pathByLocale` lists only the locales in
 * which the page exists (a product missing in one market gets no alternate
 * there). x-default points at the market chooser at the site root.
 */
export function alternatesFor(
  locale: Locale,
  pathByLocale: Partial<Record<Locale, string>>,
  env: Record<string, string | undefined> = process.env
) {
  const origin = siteUrl(env)
  const own = pathByLocale[locale]
  if (!origin || !own) return undefined
  const languages: Record<string, string> = {}
  for (const l of locales) {
    const p = pathByLocale[l]
    if (p) languages[localeTag[l]] = `${origin}${p}`
  }
  if (Object.keys(languages).length > 1) languages["x-default"] = `${origin}/`
  return { canonical: `${origin}${own}`, languages }
}

/** robots.txt rules: allow public pages, block private ones, point to the sitemap. */
export function robotsFor(
  env: Record<string, string | undefined> = process.env
) {
  const origin = siteUrl(env)
  if (!indexingEnabled(env) || !origin) {
    return { rules: { userAgent: "*", disallow: "/" } }
  }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        ...locales.flatMap((l) => privatePaths.map((p) => `/${l}${p}`)),
        "/switch-market",
      ],
    },
    sitemap: `${origin}/sitemap.xml`,
  }
}

export interface SitemapEntry {
  url: string
  alternates?: { languages: Record<string, string> }
}

/** Sitemap entries: the two locale homepages and every displayable product. */
export function sitemapFor(
  productsByLocale: Record<Locale, { handle: string }[]>,
  env: Record<string, string | undefined> = process.env
): SitemapEntry[] {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return []
  const entries: SitemapEntry[] = []
  const langs = (paths: Partial<Record<Locale, string>>) => {
    const languages: Record<string, string> = {}
    for (const l of locales) {
      if (paths[l]) languages[localeTag[l]] = `${origin}${paths[l]}`
    }
    return Object.keys(languages).length > 1 ? { languages } : undefined
  }
  entries.push(
    ...locales.map((l) => ({
      url: `${origin}/${l}`,
      alternates: langs(Object.fromEntries(locales.map((x) => [x, `/${x}`]))),
    }))
  )
  const handles = new Set(
    locales.flatMap((l) => productsByLocale[l].map((p) => p.handle))
  )
  for (const handle of handles) {
    const paths: Partial<Record<Locale, string>> = {}
    for (const l of locales) {
      if (productsByLocale[l].some((p) => p.handle === handle))
        paths[l] = `/${l}/products/${handle}`
    }
    for (const l of locales) {
      if (paths[l])
        entries.push({ url: `${origin}${paths[l]}`, alternates: langs(paths) })
    }
  }
  // Legal pages (AG-013-19b): same URL set in both locales, with alternates.
  for (const page of legalPages) {
    const paths = Object.fromEntries(
      locales.map((l) => [l, `/${l}/legal/${page}`])
    ) as Record<Locale, string>
    for (const l of locales) {
      entries.push({ url: `${origin}${paths[l]}`, alternates: langs(paths) })
    }
  }
  return entries
}

function absoluteImage(src: string, origin: string): string {
  return /^https?:\/\//.test(src) ? src : `${origin}${src}`
}

/**
 * schema.org Product with one Offer per variant, priced in the store's own
 * currency from the Store API (never converted). Null without a site origin or while indexing is off.
 */
export function productJsonLd(
  product: ProductView,
  locale: Locale,
  env: Record<string, string | undefined> = process.env
) {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return null
  const url = `${origin}/${locale}/products/${product.handle}`
  const offers = product.variants
    .filter((v) => v.price)
    .map((v) => ({
      "@type": "Offer",
      url,
      price: (v.price as { amount: number }).amount.toFixed(2),
      priceCurrency: (
        v.price as { currencyCode: string }
      ).currencyCode.toUpperCase(),
      availability: v.available
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
    }))
  if (offers.length === 0) return null
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    description: product.description,
    image: product.images.map((i) => absoluteImage(i, origin)),
    url,
    inLanguage: localeTag[locale],
    offers:
      offers.length === 1
        ? offers[0]
        : {
            "@type": "AggregateOffer",
            offerCount: offers.length,
            lowPrice: Math.min(...offers.map((o) => Number(o.price))).toFixed(
              2
            ),
            priceCurrency: offers[0].priceCurrency,
            offers,
          },
  }
}

export function breadcrumbJsonLd(
  locale: Locale,
  homeName: string,
  product: { title: string; handle: string },
  env: Record<string, string | undefined> = process.env
) {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return null
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: homeName,
        item: `${origin}/${locale}`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: product.title,
        item: `${origin}/${locale}/products/${product.handle}`,
      },
    ],
  }
}

/** schema.org Organization for the homepage; null while indexing is off. */
export function organizationJsonLd(
  locale: Locale,
  name: string,
  env: Record<string, string | undefined> = process.env
) {
  const origin = siteUrl(env)
  if (!origin || !indexingEnabled(env)) return null
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name,
    url: `${origin}/${locale}`,
  }
}

/** JSON for an inline ld+json script: `<` is escaped so text can't close the tag. */
export function jsonLdString(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}
