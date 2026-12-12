import type { StoreProfile } from "../../launch/types"

/**
 * Cart and checkout counts per product (product-lifecycle.md section 8.1,
 * D-033 (2)). Counted only while the store's
 * `measurement_cart_counts_enabled` switch is on; with it off, no cart or
 * `order_access` row is read. Read-only: nothing here writes the switch, a
 * cart or an order. The result holds counts only, never a cart, order or
 * customer ID, and no "orders per counted view" ratio.
 */

export const CART_COUNTS_DISABLED = "cart_counts_disabled" as const

/** A cart as `query.graph` returns it, lines read with soft-deleted rows. */
export type RawCart = {
  id: string
  sales_channel_id?: string | null
  created_at?: string | Date | null
  items?: { product_id?: string | null }[] | null
}

export type RawOrderAccess = { cart_id: string }

export type CartFilter = {
  sales_channel_id: string
  /** Omitted: every product found in the carts. */
  product_ids?: string[]
  /** Carts created in `[created_from, created_to)`. */
  created_from: Date
  created_to: Date
}

/** The Medusa reads `cartCounts` needs; wired by the lead. */
export type CartCountPorts = {
  /** `StoreSetup.getStore`; throws `store_not_found` for an unknown store. */
  getStore(
    store_id: string
  ): Promise<
    Pick<
      StoreProfile,
      "id" | "sales_channel_id" | "measurement_cart_counts_enabled"
    >
  >
  /**
   * Carts of one sales channel created in the period that had a line of one
   * of these products. Lines include soft-deleted rows (`withDeleted`), so a
   * removed line still counts. Every line of the cart may be returned, and
   * one cart may come back split over several rows with the same `id` (for
   * example one row per page of lines): `cartCounts` merges their items.
   */
  carts(filter: CartFilter): Promise<RawCart[]>
  /**
   * Carts of these IDs as they are now: live rows only, lines without
   * soft-deleted rows. A checkout start is split by the cart's current
   * products. Rows with the same `id` are merged like in `carts`.
   */
  currentCarts(cart_ids: string[]): Promise<RawCart[]>
  /** Live `order_access` rows of these carts only (no soft-deleted rows). */
  orderAccess(cart_ids: string[]): Promise<RawOrderAccess[]>
}

export type CartCountsInput = {
  /** `store_profile.id`. */
  store: string
  /** Omitted: every carted product, sold or not. */
  product_ids?: string[]
  /** Period `[from, to)`. */
  from: Date
  to: Date
}

export type CartCount = {
  /** Carts that contained the product, one per cart, removed lines included. */
  carts_with_product: number
  /** A count read from records. */
  carts_label: "actual"
  /** Started checkouts whose cart contains the product now. */
  checkout_starts: number
  /** The product split uses the cart as it is now (spike 1.2). */
  checkout_starts_label: "estimated"
}

export type CartCountsResult =
  | { disabled: typeof CART_COUNTS_DISABLED }
  | { products: Record<string, CartCount> }

const time = (v: RawCart["created_at"]): number =>
  v == null ? NaN : new Date(v).getTime()

/**
 * Requested products per cart ID, merging the items of every accepted row
 * that carries the same ID. Rows that fail `accept` add nothing.
 */
function productsByCart(
  rows: RawCart[],
  wanted: Set<string> | null,
  accept: (cart: RawCart) => boolean
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const cart of rows) {
    if (!accept(cart)) continue
    const found = out.get(cart.id) ?? new Set<string>()
    out.set(cart.id, found)
    for (const item of cart.items ?? [])
      if (item.product_id && (!wanted || wanted.has(item.product_id)))
        found.add(item.product_id)
  }
  return out
}

export async function cartCounts(
  input: CartCountsInput,
  ports: CartCountPorts
): Promise<CartCountsResult> {
  const store = await ports.getStore(input.store)
  // Strictly true: a missing or malformed field keeps the switch off.
  if (store.measurement_cart_counts_enabled !== true)
    return { disabled: CART_COUNTS_DISABLED }

  const product_ids = input.product_ids
    ? [...new Set(input.product_ids)]
    : undefined
  const wanted = product_ids ? new Set(product_ids) : null
  const products: Record<string, CartCount> = {}
  const slot = (id: string): CartCount =>
    (products[id] ??= {
      carts_with_product: 0,
      carts_label: "actual",
      checkout_starts: 0,
      checkout_starts_label: "estimated",
    })
  for (const id of product_ids ?? []) slot(id)
  if (product_ids && !product_ids.length) return { products }

  const from = input.from.getTime()
  const to = input.to.getTime()
  const channel = store.sales_channel_id
  // The port filters too; checking again keeps two stores from ever mixing.
  const inStore = (cart: RawCart) =>
    channel != null &&
    cart.sales_channel_id === channel &&
    time(cart.created_at) >= from &&
    time(cart.created_at) < to

  const cartProducts = productsByCart(
    await ports.carts({
      sales_channel_id: channel,
      product_ids,
      created_from: input.from,
      created_to: input.to,
    }),
    wanted,
    inStore
  )
  const counted: string[] = []
  for (const [cart_id, found] of cartProducts) {
    for (const id of found) slot(id).carts_with_product++
    if (found.size) counted.push(cart_id)
  }
  if (!counted.length) return { products }

  const started = new Set(
    (await ports.orderAccess(counted)).map((row) => row.cart_id)
  )
  const startedIds = counted.filter((id) => started.has(id))
  if (!startedIds.length) return { products }

  const allowed = new Set(startedIds)
  const current = productsByCart(
    await ports.currentCarts(startedIds),
    wanted,
    (cart) => allowed.has(cart.id) && inStore(cart)
  )
  for (const found of current.values())
    for (const id of found) slot(id).checkout_starts++
  return { products }
}
