import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { CatalogueImage } from "@/components/CatalogueImage"
import { ProductPurchase } from "@/components/ProductPurchase"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { fill, getDictionary } from "@/i18n"
import { toProductView, type ProductView } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { pageLocale } from "@/lib/page-locale"
import { alternatesFor, jsonLdString, productJsonLd } from "@/lib/seo"
import { getProductByHandle } from "@/lib/store"
import styles from "./product.module.css"

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/products/[handle]">): Promise<Metadata> {
  const locale = await pageLocale()
  const { handle } = await params
  try {
    const raw = await getProductByHandle(locale, handle)
    const product = raw ? toProductView(raw) : null
    if (!product) return {}
    return {
      title: product.title,
      description: product.description.slice(0, 160),
      alternates: alternatesFor(locale, `/products/${product.handle}`),
    }
  } catch (error) {
    if (error instanceof BackendUnavailableError) return {}
    throw error
  }
}

async function ProductDetail({
  locale,
  params,
}: {
  locale: Locale
  params: PageProps<"/[locale]/products/[handle]">["params"]
}) {
  const { handle } = await params
  const dict = getDictionary(locale)
  let product: ProductView | null = null
  let unavailable = false
  try {
    const raw = await getProductByHandle(locale, handle)
    product = raw ? toProductView(raw) : null
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
    unavailable = true
  }
  if (unavailable) {
    return (
      <StatusMessage tone="error" testId="backend-unavailable">
        <p>{dict.states.backendUnavailable}</p>
      </StatusMessage>
    )
  }
  if (!product) notFound()

  const jsonLd = productJsonLd(product, locale)
  return (
    <article className={styles.product} data-testid="product-detail">
      {jsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(jsonLd) }}
        />
      ) : null}
      <div className={styles.gallery}>
        {product.images.map((src, index) => (
          <CatalogueImage
            key={src}
            src={src}
            alt={
              index === 0
                ? fill(dict.product.imageAlt, { title: product.title })
                : ""
            }
            size={600}
            sizes="(min-width: 48rem) 50vw, 100vw"
            priority={index === 0}
            className={styles.image}
          />
        ))}
      </div>
      <div className={styles.details}>
        <h1 data-testid="product-title">{product.title}</h1>
        {product.subtitle ? (
          <p className={styles.subtitle}>{product.subtitle}</p>
        ) : null}
        <ProductPurchase
          locale={locale}
          product={{
            id: product.id,
            options: product.options,
            variants: product.variants,
          }}
          text={dict.product}
        />
        <div className={styles.description}>
          {product.description.split(/\n{2,}/).map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      </div>
    </article>
  )
}

export default async function ProductPage({
  params,
}: PageProps<"/[locale]/products/[handle]">) {
  const locale = await pageLocale()
  const dict = getDictionary(locale)
  return (
    <>
      <p className={styles.back}>
        <Link href={`/${locale}`}>← {dict.product.backToCatalogue}</Link>
      </p>
      <Suspense fallback={<LoadingState label={dict.states.loading} />}>
        <ProductDetail locale={locale} params={params} />
      </Suspense>
    </>
  )
}
