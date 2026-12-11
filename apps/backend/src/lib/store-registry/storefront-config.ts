import { z } from "@medusajs/framework/zod"

/**
 * Storefront configuration of one store (brief AG-014-01 deliverable 3):
 * theme tokens, locales and legal page references. Values are tokens and
 * references, never markup or script; the storefront renders them as data.
 */

/** Font stacks the storefront ships; anything else would load a third-party font. */
export const FONT_FAMILIES = ["system", "serif", "sans", "mono"] as const

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be #rrggbb")
/** A storefront path such as `/legal/terms`; no scheme, no host, no query. */
const pagePath = z
  .string()
  .max(200)
  .regex(
    /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/,
    "must be a site path like /legal/terms"
  )

export const themeSchema = z.strictObject({
  primary_color: hex,
  accent_color: hex,
  background_color: hex,
  text_color: hex,
  font_family: z.enum(FONT_FAMILIES),
  radius_px: z.number().int().min(0).max(24),
})
export type ThemeTokens = z.infer<typeof themeSchema>

export const legalPagesSchema = z.strictObject({
  terms: pagePath,
  privacy: pagePath,
  returns: pagePath,
  imprint: pagePath,
})
export type LegalPages = z.infer<typeof legalPagesSchema>

export const storefrontConfigSchema = z.strictObject({
  theme: themeSchema,
  legal_pages: legalPagesSchema,
})
export type StorefrontConfig = z.infer<typeof storefrontConfigSchema>

export const DEFAULT_STOREFRONT_CONFIG: StorefrontConfig = Object.freeze({
  theme: Object.freeze({
    primary_color: "#1f2937",
    accent_color: "#2563eb",
    background_color: "#ffffff",
    text_color: "#111827",
    font_family: "system",
    radius_px: 6,
  }),
  legal_pages: Object.freeze({
    terms: "/legal/terms",
    privacy: "/legal/privacy",
    returns: "/legal/returns",
    imprint: "/legal/imprint",
  }),
}) as StorefrontConfig

/** The fields of a registry entry the public projection reads. */
export type StorefrontSource = {
  store_id: string
  brand: string
  status: string
  markets: string[]
  languages: string[]
  currencies: string[]
  storefront_config: StorefrontConfig
}

export type PublicStorefrontConfig = {
  store_id: string
  brand: string
  status: string
  markets: string[]
  locales: string[]
  default_locale: string
  currencies: string[]
  theme: ThemeTokens
  legal_pages: LegalPages
}

/**
 * What a storefront may see of its own store. Built field by field from one
 * entry (an allow list), so niche, policy and automation references, key and
 * price list ids and every other store's data stay out.
 */
export function publicStorefrontConfig(
  entry: StorefrontSource
): PublicStorefrontConfig {
  const cfg = storefrontConfigSchema.parse(entry.storefront_config)
  return {
    store_id: entry.store_id,
    brand: entry.brand,
    status: entry.status,
    markets: [...entry.markets],
    locales: [...entry.languages],
    default_locale: entry.languages[0],
    currencies: [...entry.currencies],
    theme: { ...cfg.theme },
    legal_pages: { ...cfg.legal_pages },
  }
}
