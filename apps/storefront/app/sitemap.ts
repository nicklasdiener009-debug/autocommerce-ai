import type { MetadataRoute } from "next"
import { locales, type Locale } from "@/i18n/config"
import { toProductViews } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { sitemapFor } from "@/lib/seo"
import { listProducts } from "@/lib/store"

// Runtime env (store hosts, indexing switch) applies per request, not at build (IR-W2-52).
export const dynamic = "force-dynamic"

// Only displayable (published, priced) products are listed. A backend outage
// yields the locale homepages only, never an error page for crawlers.

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const byLocale = {} as Record<Locale, { handle: string }[]>
  for (const locale of locales) {
    try {
      byLocale[locale] = toProductViews(await listProducts(locale))
    } catch (error) {
      if (!(error instanceof BackendUnavailableError)) throw error
      byLocale[locale] = []
    }
  }
  return sitemapFor(byLocale)
}
