import type { Metadata } from "next"
import Link from "next/link"
import { notFound, permanentRedirect } from "next/navigation"
import { Suspense } from "react"
import { CatalogueImage } from "@/components/CatalogueImage"
import { ProductPurchase } from "@/components/ProductPurchase"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import { locales, type Locale } from "@/i18n/config"
import { fill, getDictionary } from "@/i18n"
import { toProductView, type ProductView } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { pageLocale } from "@/lib/page-locale"
import {
  alternatesFor,
  breadcrumbJsonLd,
  jsonLdString,
  productJsonLd,
} from "@/lib/seo"
import { getProductByHandle, getRedirectHandle } from "@/lib/store"
import { ProductSafety } from "@/components/ProductSafety"
import styles from "./product.module.css"

async function displayable(
  locale: Locale,
  handle: string
): Promise<ProductView | null> {
  try {
    const raw = await getProductByHandle(locale, handle)
    return raw ? toProductView(raw, locale) : null
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
    return null
  }
}

async function redirectTarget(
  locale: Locale,
  handle: string
): Promise<string | null> {
  try {
    return await getRedirectHandle(locale, handle)
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
    return null
  }
}

/** Canonical and hreflang only for locales where the product is displayable. */
export async function generateMetadata({
  params,
}: PageProps<"/[locale]/products/[handle]">): Promise<Metadata> {
  const locale = await pageLocale()
  const { handle } = await params
  const product = await displayable(locale, handle)
  if (!product) {
    // B127-07: metadata blocks the response for crawlers, so they get a
    // real permanent redirect from an old import handle.
    const next = await redirectTarget(locale, handle)
    if (next) permanentRedirect(`/${locale}/products/${next}`)
    return {}
  }
  const paths: Partial<Record<Locale, string>> = {}
  for (const l of locales) {
    if (l === locale || (await displayable(l, handle))) {
      paths[l] = `/${l}/products/${handle}`
    }
  }
  return {
    title: product.title,
    description: product.description.slice(0, 160),
    alternates: alternatesFor(locale, paths),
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
    product = raw ? toProductView(raw, locale) : null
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
  if (!product) {
    // B127-07: an old import handle moves permanently to the new one.
    const next = await redirectTarget(locale, handle)
    if (next) permanentRedirect(`/${locale}/products/${next}`)
    notFound()
  }

  const ld = [
    productJsonLd(product, locale),
    breadcrumbJsonLd(locale, dict.meta.siteName, product),
  ].filter((item) => item !== null)
  return (
    <article className={styles.product} data-testid="product-detail">
      {ld.map((item, index) => (
        <script
          key={index}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(item) }}
        />
      ))}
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
        {product.safety ? (
          <ProductSafety
            safety={product.safety}
            skus={product.variants.map((v) => v.sku)}
            text={dict.product}
          />
        ) : null}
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
