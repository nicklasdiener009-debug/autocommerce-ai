import type { RoutingInput } from "../order-ops/routing"
import type { MarketDefinition } from "../markets"
import { StoreRegistryError } from "./errors"

/**
 * Regional supplier routing input (brief deliverable 6). Narrows a
 * `RoutingInput` to what the store's market allows before `routeOrder`
 * runs; `routeOrder` itself is unchanged (contract 4.2).
 *
 * - The destination must be a country of one of the store's markets.
 * - Each offer's `ships_to` is intersected with the market's
 *   `supplier_eligibility.ships_to`, so a supplier outside the market reads
 *   as `destination_unsupported`. Unknown (`null`) stays unknown.
 * - Suppliers the store blocks for that market are removed (`no_offer` if
 *   nothing else is left) and listed in `excluded`.
 * - With `require_known_cost_currency`, offers without a cost currency are
 *   kept: routing already treats them as ineligible (`cost_unknown`).
 */
export type MarketSupplierRules = Record<string, { blocked_supplier_ids: string[] }>

export function regionalRoutingInput(
  input: RoutingInput,
  ctx: {
    store_markets: readonly string[]
    markets: readonly MarketDefinition[]
    rules?: MarketSupplierRules
  }
): {
  input: RoutingInput
  market: string
  excluded: { variant_id: string; supplier_id: string; reason: "blocked_for_market" }[]
} {
  const country = input.destination_country.toLowerCase()
  const market = ctx.markets.find(
    (m) => ctx.store_markets.includes(m.code) && m.countries.includes(country)
  )
  if (!market)
    throw new StoreRegistryError(
      "destination_not_in_store_markets",
      409,
      "the destination is not a country of this store's markets"
    )
  const allowed = new Set(market.supplier_eligibility.ships_to.map((c) => c.toUpperCase()))
  const blocked = new Set(ctx.rules?.[market.code]?.blocked_supplier_ids ?? [])
  const excluded: { variant_id: string; supplier_id: string; reason: "blocked_for_market" }[] = []
  const offers = input.offers.flatMap((o) => {
    if (blocked.has(o.supplier_id)) {
      excluded.push({ variant_id: o.variant_id, supplier_id: o.supplier_id, reason: "blocked_for_market" })
      return []
    }
    return [
      {
        ...o,
        ships_to: o.ships_to === null ? null : o.ships_to.filter((c) => allowed.has(c.toUpperCase())),
      },
    ]
  })
  return { input: { ...input, offers }, market: market.code, excluded }
}
