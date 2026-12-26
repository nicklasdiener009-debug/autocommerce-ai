import type { Metadata } from "next"
import { Suspense } from "react"
import { ProductGrid } from "@/components/ProductGrid"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { getDictionary } from "@/i18n"
import { toProductViews, type ProductView } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { pageLocale } from "@/lib/page-locale"
import { alternatesFor, jsonLdString, organizationJsonLd } from "@/lib/seo"
import { listProducts } from "@/lib/store"

export async function generateMetadata(): Promise<Metadata> {
  const locale = await pageLocale()
  return {
    alternates: alternatesFor(locale, { nl: "/nl", de: "/de" }),
  }
}

async function Catalogue({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale)
  let products: ProductView[] | null = null
  try {
    products = toProductViews(await listProducts(locale), locale)
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
  }
  if (!products) {
    return (
      <StatusMessage tone="error" testId="backend-unavailable">
        <p>{dict.states.backendUnavailable}</p>
      </StatusMessage>
    )
  }
  return <ProductGrid locale={locale} dict={dict} products={products} />
}

export default async function HomePage() {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  const org = organizationJsonLd(locale, dict.meta.siteName)
  return (
    <>
      {org ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(org) }}
        />
      ) : null}
      <h1>{dict.catalogue.heading}</h1>
      <p>{dict.catalogue.intro}</p>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <Catalogue locale={locale} />
      </Suspense>
    </>
  )
}
