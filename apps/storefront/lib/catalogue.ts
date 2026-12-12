// Product view model: turns Store API products into what the pages render.
// Pure functions, no I/O, so they are testable with fixtures.
import { toImageSrc } from "./catalogue-image"
import { readMoney } from "./money"
import type { StoreProduct, StoreVariant } from "./medusa/types"

export interface Money {
  amount: number
  currencyCode: string
}

export interface VariantView {
  id: string
  title: string
  available: boolean
  price: Money | null
  /** option id -> value */
  optionValues: Record<string, string>
}

export interface ProductView {
  id: string
  handle: string
  title: string
  subtitle: string | null
  description: string
  images: string[]
  /** Alt text per image (same order); falls back to the product title. */
  imageAlts: string[]
  options: { id: string; title: string; values: string[] }[]
  variants: VariantView[]
  /** Lowest variant price, for "from" display only. */
  fromPrice: Money | null
  available: boolean
}

export function variantPrice(variant: StoreVariant): Money | null {
  const price = variant.calculated_price
  if (!price || !price.currency_code) return null
  const amount = price.calculated_amount_with_tax ?? price.calculated_amount
  return readMoney(amount, price.currency_code)
}

export function isVariantAvailable(variant: StoreVariant): boolean {
  return (
    variant.manage_inventory === true && (variant.inventory_quantity ?? 0) > 0
  )
}

/**
 * Contract section 3: displayable only with a title and description in the
 * requested locale, at least one image, and every variant with a SKU and a
 * price. Published status and sales channel are enforced by the backend.
 */
export function toProductView(product: StoreProduct): ProductView | null {
  const title = product.title?.trim()
  const description = product.description?.trim()
  if (!title || !description || !product.handle) return null

  const images = [
    product.thumbnail,
    ...(product.images ?? []).map((i) => i.url),
  ]
    .map((url) => toImageSrc(url))
    .filter((path): path is string => path !== null)
  const uniqueImages = [...new Set(images)]
  if (uniqueImages.length === 0) return null
  const altByUrl = new Map<string, string>()
  for (const i of product.images ?? []) {
    const src = toImageSrc(i.url)
    const alt = i.metadata?.alt
    if (src && typeof alt === "string" && alt.trim() && !altByUrl.has(src)) {
      altByUrl.set(src, alt.trim().slice(0, 125))
    }
  }
  const imageAlts = uniqueImages.map((src) => altByUrl.get(src) ?? title)

  const rawVariants = product.variants ?? []
  if (rawVariants.length === 0) return null

  const variants: VariantView[] = []
  for (const variant of rawVariants) {
    const price = variantPrice(variant)
    if (variant.manage_inventory !== true || !variant.sku || !price) return null
    const optionValues: Record<string, string> = {}
    for (const option of variant.options ?? []) {
      if (option.option_id) optionValues[option.option_id] = option.value
    }
    variants.push({
      id: variant.id,
      title: variant.title ?? "",
      available: isVariantAvailable(variant),
      price,
      optionValues,
    })
  }

  const options = (product.options ?? []).map((option) => ({
    id: option.id,
    title: option.title,
    values: [...new Set((option.values ?? []).map((v) => v.value))],
  }))

  let fromPrice: Money | null = null
  for (const variant of variants) {
    if (
      variant.price &&
      (!fromPrice || variant.price.amount < fromPrice.amount)
    ) {
      fromPrice = variant.price
    }
  }

  return {
    id: product.id,
    handle: product.handle,
    title,
    subtitle: product.subtitle?.trim() || null,
    description,
    images: uniqueImages,
    imageAlts,
    options,
    variants,
    fromPrice,
    available: variants.some((v) => v.available),
  }
}

export function toProductViews(products: StoreProduct[]): ProductView[] {
  return products
    .map(toProductView)
    .filter((product): product is ProductView => product !== null)
}

/** Find the variant matching every selected option value, if any. */
export function findVariant(
  product: Pick<ProductView, "variants" | "options">,
  selection: Record<string, string>
): VariantView | null {
  if (product.options.length === 0) return product.variants[0] ?? null
  return (
    product.variants.find((variant) =>
      product.options.every(
        (option) =>
          selection[option.id] !== undefined &&
          variant.optionValues[option.id] === selection[option.id]
      )
    ) ?? null
  )
}

/** Default selection: the first available variant, else the first variant. */
export function defaultSelection(
  product: Pick<ProductView, "variants">
): Record<string, string> {
  const variant =
    product.variants.find((v) => v.available) ?? product.variants[0]
  return variant ? { ...variant.optionValues } : {}
}
