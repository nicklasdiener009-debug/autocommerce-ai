import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { toCents } from "../../modules/stripe-checkout/money"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"
import { REGION_RULE } from "../../modules/store-launch/rules"
import type StoreLaunchModuleService from "../../modules/store-launch/service"

/**
 * Store price floor at checkout start (AG-007-20, owner rule P7: a store sells
 * a product only at its approved store price, 20 % margin, no discount
 * display). Promotions, campaigns and channels outside the stores bypass the
 * store price lists, so start refuses a cart that would sell a store product
 * below that price:
 *
 * - In a store's channel every line must pay at least the store's own price
 *   for the variant, net of promotion adjustments. A line without a store
 *   price is refused (no fallback to the general price, P7-02). Shipping
 *   adjustments are refused too: they lower the margin the price was approved
 *   with.
 * - In any other channel (a new channel, the demo channel, no channel), a
 *   variant with a store price must pay at least the highest store price for
 *   it, net of promotions, so no channel sells below any store (closes
 *   new-channel selling at a lower base price).
 *
 * Variants with no store price outside store channels are untouched.
 */

export const BELOW_STORE_PRICE_CODE = "below_store_price"
export const BELOW_STORE_PRICE_MESSAGE =
  "An item cannot be sold at this price; remove the discount or contact the store"

/** Cart fields the check reads (added to the start route's cart read). */
export const PRICE_FLOOR_CART_FIELDS = [
  "sales_channel_id",
  "region_id",
  "items.variant_id",
  "items.quantity",
  "items.unit_price",
  "items.is_tax_inclusive",
  "items.adjustments.amount",
  "shipping_methods.adjustments.amount",
]

export type FloorLine = {
  variant_id: string
  quantity: number
  /** Cents. */
  unit_price: number
  /** Cents, each a line-total adjustment (Medusa stores the line's amount). */
  adjustments: number[]
  /** Medusa `is_tax_inclusive` (margin floor, B130-06). */
  tax_inclusive?: boolean
}

export type PriceFloorInput = {
  /** The cart's channel belongs to a store profile. */
  store_cart: boolean
  /**
   * Floor per variant in cents for the cart's region: the store's own price
   * in a store cart, otherwise the highest price of any store.
   */
  floors: ReadonlyMap<string, number>
  lines: FloorLine[]
  /** Cents. */
  shipping_adjustments: number[]
  /**
   * The store whose channel the cart is in (null outside store channels);
   * the margin floor (B130-06) reads this store's cost data.
   */
  store?: { id: string; market: string; currency: string } | null
  /**
   * Outside a store channel (B140-08): per variant, the stores whose own
   * price list sells it in the cart's region. The margin floor then holds on
   * each of those stores' cost data; a variant no store sells has no cost
   * data and is refused.
   */
  sellers?: ReadonlyMap<
    string,
    readonly { id: string; market: string; currency: string }[]
  >
}

export type PriceFloorRefusal = {
  reason:
    | "below_store_price"
    | "no_store_price"
    | "shipping_discount"
    | "undercuts_store"
}

/** Pure decision; `null` means the cart may be sold. */
export function evaluatePriceFloor(
  input: PriceFloorInput
): PriceFloorRefusal | null {
  for (const line of input.lines) {
    const floor = input.floors.get(line.variant_id)
    if (floor === undefined) {
      if (input.store_cart) return { reason: "no_store_price" }
      continue
    }
    const discount = line.adjustments.reduce((s, a) => s + a, 0)
    if (line.unit_price * line.quantity - discount < floor * line.quantity) {
      return {
        reason: input.store_cart ? "below_store_price" : "undercuts_store",
      }
    }
  }
  if (input.store_cart && input.shipping_adjustments.some((a) => a !== 0)) {
    return { reason: "shipping_discount" }
  }
  return null
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

const cents = (v: unknown) => toCents(v as never)

/**
 * Reads the stores and their EUR prices for the cart's variants. A price
 * applies when it has no region rule or the cart's region; per store the
 * lowest applicable price counts (store prices are region-less today, review
 * S-06).
 */
export async function loadPriceFloorInput(
  scope: MedusaContainer,
  cart: any
): Promise<PriceFloorInput> {
  const lines: FloorLine[] = (cart.items ?? []).map((i: any) => ({
    variant_id: String(i.variant_id),
    quantity: Number(i.quantity),
    unit_price: cents(i.unit_price),
    adjustments: (i.adjustments ?? []).map((a: any) => cents(a.amount)),
    tax_inclusive: i.is_tax_inclusive !== false,
  }))
  const shipping_adjustments: number[] = (cart.shipping_methods ?? []).flatMap(
    (m: any) => (m.adjustments ?? []).map((a: any) => cents(a.amount))
  )
  const stores = await scope
    .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
    .listStores()
  const channel: string | null = cart.sales_channel_id ?? null
  const own = channel
    ? stores.find((s) => s.sales_channel_id === channel)
    : undefined
  const store_cart = !!own
  const store = own
    ? { id: own.id, market: own.market, currency: own.currency }
    : null
  // price list -> variant -> lowest applicable store price
  const perStore = new Map<string, Map<string, number>>()
  const variantIds = [...new Set(lines.map((l) => l.variant_id))]
  if (stores.length && variantIds.length) {
    const query = scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    const { data: variants } = await query.graph({
      entity: "variant",
      fields: ["id", "price_set.id"],
      filters: { id: variantIds },
    })
    const variantOf = new Map<string, string>()
    for (const v of variants)
      if (v?.price_set?.id) variantOf.set(v.price_set.id, v.id)
    const lists = stores
      .filter((s) => !store_cart || s.sales_channel_id === channel)
      .map((s) => s.price_list_id)
    const rows = variantOf.size
      ? ((await scope.resolve(Modules.PRICING).listPrices(
          {
            price_list_id: lists,
            price_set_id: [...variantOf.keys()],
          } as any,
          { relations: ["price_rules"], take: null } as any
        )) as any[])
      : []
    for (const p of rows) {
      if (String(p.currency_code).toLowerCase() !== "eur") continue
      const variant = variantOf.get(p.price_set_id ?? p.price_set?.id)
      if (!variant || !p.price_list_id) continue
      const region = (p.price_rules ?? []).find(
        (r: any) => r.attribute === REGION_RULE
      )
      if (region && String(region.value) !== cart.region_id) continue
      const amount = cents(p.raw_amount ?? p.amount)
      const own = perStore.get(p.price_list_id) ?? new Map<string, number>()
      perStore.set(p.price_list_id, own)
      const prev = own.get(variant)
      if (prev === undefined || amount < prev) own.set(variant, amount)
    }
  }
  // A store cart reads only its own list; otherwise the highest store wins.
  const floors = new Map<string, number>()
  for (const own of perStore.values())
    for (const [variant, amount] of own)
      floors.set(variant, Math.max(amount, floors.get(variant) ?? amount))
  // B140-08: outside a store channel, which stores sell each variant.
  const sellers = new Map<
    string,
    { id: string; market: string; currency: string }[]
  >()
  if (!store_cart)
    for (const [list, own] of perStore) {
      const s = stores.find((x) => x.price_list_id === list)
      if (!s) continue
      const ref = { id: s.id, market: s.market, currency: s.currency }
      for (const variant of own.keys())
        sellers.set(variant, [...(sellers.get(variant) ?? []), ref])
    }
  return { store_cart, store, floors, lines, shipping_adjustments, sellers }
}
