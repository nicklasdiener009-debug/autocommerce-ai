import Link from "next/link"
import { CatalogueImage } from "@/components/CatalogueImage"
import type { Locale } from "@/i18n/config"
import { fill, type Dictionary } from "@/i18n/types"
import type { ProductView } from "@/lib/catalogue"
import { formatMoney } from "@/lib/money"
import styles from "./ProductGrid.module.css"

export function ProductGrid({
  locale,
  dict,
  products,
}: {
  locale: Locale
  dict: Dictionary
  products: ProductView[]
}) {
  if (products.length === 0) {
    return (
      <p className={styles.empty} data-testid="catalogue-empty">
        {dict.catalogue.empty}
      </p>
    )
  }
  return (
    <ul className={styles.grid} data-testid="product-grid">
      {products.map((product, index) => {
        const price = product.fromPrice
          ? formatMoney(
              product.fromPrice.amount,
              product.fromPrice.currencyCode,
              locale
            )
          : null
        const hasRange =
          new Set(product.variants.map((v) => v.price?.amount)).size > 1
        return (
          <li
            key={product.id}
            className={styles.card}
            data-testid="product-card"
          >
            <Link
              href={`/${locale}/products/${product.handle}`}
              className={styles.link}
            >
              <CatalogueImage
                src={product.images[0]}
                alt=""
                size={600}
                sizes="(min-width: 48rem) 15rem, 100vw"
                // B183-06: the first card is the LCP candidate; the rest load lazily.
                priority={index === 0}
                className={styles.image}
              />
              <span className={styles.body}>
                <span className={styles.title}>{product.title}</span>
                {product.subtitle ? (
                  <span className={styles.subtitle}>{product.subtitle}</span>
                ) : null}
                <span className={styles.price}>
                  {price
                    ? hasRange
                      ? fill(dict.catalogue.fromPrice, { price })
                      : price
                    : dict.catalogue.priceUnavailable}
                </span>
                {!product.available ? (
                  <span className={styles.badge}>{dict.catalogue.soldOut}</span>
                ) : null}
              </span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
