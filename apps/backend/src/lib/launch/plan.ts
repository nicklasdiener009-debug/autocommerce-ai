import { canonicalJson } from "../validation/run/hash"
import type {
  ProductStatus,
  PublicationEvent,
  PublicationStep,
  StorePrice,
  StoreState,
} from "./types"

/**
 * Publication and rollback plans (product-lifecycle.md section 7.2,
 * multi-store-pricing-spike.md sections 4.1 and 4.2): the ordered Medusa steps
 * for one store. A plan names only its own store; it never touches another
 * store's link or prices, stock or the base price. The product status is the
 * last step and is recalculated from the stores that are live afterwards.
 *
 * Order. Prices come before the link and the status comes last. When the
 * intended state has no link, the link is removed before any price, so the
 * product is never visible in the store without its intended store prices
 * (a store never sells at the general price, D-032 item 2).
 */

/** `published` when at least one store is live, else `draft`. */
export const productStatusAfter = (
  live_stores: readonly string[]
): ProductStatus => (live_stores.length > 0 ? "published" : "draft")

export type PlanContext = {
  /** The store this plan is for. */
  store_id: string
  /** Stores other than this one that are live now; this store is ignored. */
  other_live_store_ids: readonly string[]
}

const key = (p: Pick<StorePrice, "variant_id" | "market">) =>
  `${p.variant_id}\u0000${p.market}`

const byKey = (a: StorePrice, b: StorePrice) =>
  a.variant_id < b.variant_id
    ? -1
    : a.variant_id > b.variant_id
      ? 1
      : a.market < b.market
        ? -1
        : a.market > b.market
          ? 1
          : 0

function index(prices: readonly StorePrice[]): Map<string, StorePrice> {
  const map = new Map<string, StorePrice>()
  for (const p of prices) {
    const k = key(p)
    const seen = map.get(k)
    // Duplicate rows for one pair: keep one chosen by content, not by order.
    if (!seen || canonicalJson(p) < canonicalJson(seen)) map.set(k, p)
  }
  return map
}

/**
 * The steps that turn this store's `before` state into `intended`.
 * Price rows of a variant that loses any row are removed for the whole
 * variant, then every intended row of that variant is written again.
 */
export function publicationPlan(
  before: StoreState,
  intended: StoreState,
  ctx: PlanContext
): PublicationStep[] {
  const { store_id } = ctx
  const was = index(before.prices)
  const will = index(intended.prices)

  const removed = [
    ...new Set(
      [...was.keys()]
        .filter((k) => !will.has(k))
        .map((k) => was.get(k)!.variant_id)
    ),
  ].sort()
  const toSet = [...will.values()]
    .filter((p) => {
      const old = was.get(key(p))
      return (
        removed.includes(p.variant_id) ||
        !old ||
        canonicalJson(old) !== canonicalJson(p)
      )
    })
    .sort(byKey)

  const priceSteps: PublicationStep[] = []
  if (removed.length > 0)
    priceSteps.push({
      kind: "remove_store_prices",
      store_id,
      variant_ids: removed,
    })
  if (toSet.length > 0)
    priceSteps.push({ kind: "set_store_prices", store_id, prices: toSet })

  const others = [...new Set(ctx.other_live_store_ids)].filter(
    (s) => s !== store_id
  )
  const live = intended.linked ? [...others, store_id] : others
  const status: PublicationStep = {
    kind: "set_product_status",
    status: productStatusAfter(live),
  }

  if (intended.linked)
    return [
      ...priceSteps,
      ...(before.linked ? [] : [{ kind: "link_store" as const, store_id }]),
      status,
    ]
  return [
    ...(before.linked ? [{ kind: "unlink_store" as const, store_id }] : []),
    ...priceSteps,
    status,
  ]
}

/**
 * Rollback of an applied event: restores that store's link and prices from
 * the event's stored before state, starting from the store's current state.
 * Null for an event that is not `applied`: a pending or failed event is
 * finished or undone by the publication job, not rolled back.
 */
export function rollbackPlan(
  event: Pick<PublicationEvent, "store_id" | "status" | "before">,
  current: StoreState,
  other_live_store_ids: readonly string[]
): PublicationStep[] | null {
  if (event.status !== "applied") return null
  return publicationPlan(current, event.before.store, {
    store_id: event.store_id,
    other_live_store_ids,
  })
}
