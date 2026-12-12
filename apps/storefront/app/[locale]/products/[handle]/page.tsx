import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { CatalogueImage } from "@/components/CatalogueImage"
import { ProductPurchase } from "@/components/ProductPurchase"
import { RetryButton } from "@/components/RetryButton"
import { LoadingState, StatusMessage } from "@/components/StatusMessage"
import type { Locale } from "@/i18n/config"
import { fill, getDictionary } from "@/i18n"
import { toProductView, type ProductView } from "@/lib/catalogue"
import { BackendUnavailableError } from "@/lib/medusa/client"
import { pageLocale } from "@/lib/page-locale"
import { getProductByHandle } from "@/lib/store"
import styles from "./product.module.css"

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
      <>
        <StatusMessage tone="error" testId="backend-unavailable">
          <p>{dict.states.backendUnavailable}</p>
        </StatusMessage>
        <RetryButton
          label={dict.states.retry}
          busyLabel={dict.payment.checking}
        />
      </>
    )
  }
  if (!product) notFound()

  return (
    <article className={styles.product} data-testid="product-detail">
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
