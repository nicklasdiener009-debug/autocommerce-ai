import type { MetadataRoute } from "next"
import { connection } from "next/server"
import { locales } from "@/i18n/config"
import { LEGAL_SLUGS, legalPath } from "@/lib/legal"

/** Public base URL: https, no path. Falls back to nothing (empty sitemap) when unset or invalid. */
export function siteBase(raw: string | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:" || url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

export function sitemapEntries(base: string): MetadataRoute.Sitemap {
  return locales.flatMap((locale) => [
    { url: `${base}/${locale}` },
    ...LEGAL_SLUGS.map((slug) => ({
      url: `${base}${legalPath(locale, slug)}`,
    })),
  ])
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection()
  const base = siteBase(process.env.STOREFRONT_SITE_URL)
  return base ? sitemapEntries(base) : []
}
