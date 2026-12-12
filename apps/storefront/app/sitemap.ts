import type { MetadataRoute } from "next"
import { locales } from "@/i18n/config"
import { toProductViews } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { indexingEnabled, siteUrl } from "@/lib/seo"
import { listProducts } from "@/lib/store"

/** One sitemap per store deployment: home and products in every locale. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = siteUrl()
  if (!origin || !indexingEnabled()) return []
  const entries: MetadataRoute.Sitemap = locales.map((l) => ({
    url: `${origin}/${l}`,
  }))
  for (const locale of locales) {
    try {
      for (const p of toProductViews(await listProducts(locale))) {
        entries.push({ url: `${origin}/${locale}/products/${p.handle}` })
      }
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
    }
  }
  return entries
}
