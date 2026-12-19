import { SHIPPING_RATES, shippingPriceMinor } from "../markets/shipping"
/**
 * Product feed for Google Merchant free listings (AG-013-16). Pure mapping
 * and serialisation: no I/O, no upload. Only published products that are
 * linked to the store's channel and have a store price in EUR enter the feed.
 */

export type FeedStore = {
  id: string
  sales_channel_id: string
  market: "nl" | "de"
  currency: string
  locales: unknown
  storefront_url: string
}

export type FeedVariant = {
  id: string
  sku?: string | null
  title?: string | null
  barcode?: string | null
  /** Store price, major units (Medusa), e.g. 12.5. */
  amount?: number | string | null
}

export type FeedProduct = {
  id: string
  handle?: string | null
  title?: string | null
  description?: string | null
  thumbnail?: string | null
  status?: string | null
  metadata?: Record<string, unknown> | null
  sales_channels?: { id: string }[] | null
  variants?: FeedVariant[] | null
}

export type FeedItem = {
  id: string
  item_group_id: string
  title: string
  description: string
  link: string
  image_link: string
  price: string
  availability: "in_stock"
  condition: "new"
  brand?: string
  gtin?: string
  shipping_country: "NL" | "DE"
  shipping_price: string
}

/** Shipping price per country as the feed writes it, "4.95 EUR" (D-045 rates). */
export const FEED_SHIPPING_PRICE: Record<"NL" | "DE", string> = {
  NL: `${(SHIPPING_RATES.nl.amount_minor / 100).toFixed(2)} EUR`,
  DE: `${(SHIPPING_RATES.de.amount_minor / 100).toFixed(2)} EUR`,
}

/**
 * The feed's shipping price for an item at `price` ("12.34 EUR"): "0.00 EUR"
 * from the market's free-shipping threshold (D-045), otherwise the rate.
 */
export function feedShippingPrice(market: "nl" | "de", price: string): string {
  const cents = Math.round(Number(price.split(" ")[0]) * 100)
  const minor = shippingPriceMinor(market, cents)
  return `${(minor / 100).toFixed(2)} EUR`
}

const MAX_TITLE = 150
const MAX_DESC = 5000

const clean = (v: unknown): string =>
  typeof v === "string"
    ? v
        .replace(
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
          ""
        )
        .trim()
    : ""

const httpsUrl = (v: unknown): string | null => {
  try {
    const u = new URL(clean(v))
    return u.protocol === "https:" && !u.username && !u.password
      ? u.toString()
      : null
  } catch {
    return null
  }
}

const GTIN = /^(\d{8}|\d{12}|\d{13}|\d{14})$/

/** "12.50 EUR", or null for a missing, zero, negative or non-finite amount. */
export function formatPrice(amount: unknown): string | null {
  const n = typeof amount === "string" ? Number(amount) : amount
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null
  return `${n.toFixed(2)} EUR`
}

/** Feed items of one store; skips whatever cannot be listed (never throws). */
export function buildFeed(
  store: FeedStore,
  products: FeedProduct[]
): FeedItem[] {
  const base = httpsUrl(store.storefront_url)
  if (!base || store.currency !== "eur") return []
  const origin = base.replace(/\/+$/, "")
  const locale =
    Array.isArray(store.locales) && typeof store.locales[0] === "string"
      ? (store.locales[0] as string)
      : store.market
  const out: FeedItem[] = []
  for (const p of products) {
    if (p.status !== "published") continue
    if (!(p.sales_channels ?? []).some((c) => c?.id === store.sales_channel_id))
      continue
    const handle = clean(p.handle)
    const title = clean(p.title).slice(0, MAX_TITLE)
    const image = httpsUrl(p.thumbnail)
    if (!handle || !title || !image) continue
    // B169-01: with a mirror base URL set, only our own copies go into a feed
    const mirrorBase = process.env.IMAGE_MIRROR_BASE_URL
    if (
      mirrorBase &&
      /^https:\/\//.test(mirrorBase) &&
      !image.startsWith(mirrorBase.replace(/\/+$/, "") + "/")
    )
      continue
    const description = (clean(p.description) || title).slice(0, MAX_DESC)
    const brand = clean(p.metadata?.brand) || undefined
    for (const v of p.variants ?? []) {
      const price = formatPrice(v.amount)
      if (!price) continue
      const gtin = clean(v.barcode)
      out.push({
        id: clean(v.sku) || v.id,
        item_group_id: p.id,
        title,
        description,
        link: `${origin}/${encodeURIComponent(locale)}/products/${encodeURIComponent(handle)}`,
        image_link: image,
        price,
        availability: "in_stock",
        condition: "new",
        ...(brand ? { brand } : {}),
        ...(GTIN.test(gtin) ? { gtin } : {}),
        shipping_country: store.market === "de" ? "DE" : "NL",
        // D-045: free from the threshold, as the checkout charges it (one
        // item at its price; review IR-W2-77 M1).
        shipping_price: feedShippingPrice(
          store.market === "de" ? "de" : "nl",
          price
        ),
      })
    }
  }
  return out
}

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/** RSS 2.0 with the Google `g:` namespace. */
export function toXml(store: FeedStore, items: FeedItem[]): string {
  const rows = items.map(
    (i) =>
      `<item><g:id>${esc(i.id)}</g:id><g:item_group_id>${esc(i.item_group_id)}</g:item_group_id><title>${esc(i.title)}</title><description>${esc(i.description)}</description><link>${esc(i.link)}</link><g:image_link>${esc(i.image_link)}</g:image_link><g:price>${i.price}</g:price><g:availability>${i.availability}</g:availability><g:condition>${i.condition}</g:condition>` +
      (i.brand ? `<g:brand>${esc(i.brand)}</g:brand>` : "") +
      (i.gtin ? `<g:gtin>${i.gtin}</g:gtin>` : "") +
      `<g:shipping><g:country>${i.shipping_country}</g:country><g:price>${i.shipping_price}</g:price></g:shipping></item>`
  )
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>${esc(store.storefront_url)}</title><link>${esc(store.storefront_url)}</link><description>Product feed</description>${rows.join("")}</channel></rss>`
}

const TSV_COLUMNS = [
  "id",
  "item_group_id",
  "title",
  "description",
  "link",
  "image_link",
  "price",
  "availability",
  "condition",
  "brand",
  "gtin",
  "shipping_country",
  "shipping_price",
] as const

/** Tab-separated feed; tabs and line breaks inside a value become spaces. */
export function toTsv(items: FeedItem[]): string {
  const cell = (v: unknown) => String(v ?? "").replace(/[\t\r\n]+/g, " ")
  return (
    [TSV_COLUMNS.join("\t")]
      .concat(
        items.map((i) =>
          TSV_COLUMNS.map((c) => cell((i as Record<string, unknown>)[c])).join(
            "\t"
          )
        )
      )
      .join("\n") + "\n"
  )
}
