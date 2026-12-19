import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  SHIPPING_RATES,
  marketBlockReason,
  type MarketBlockReason,
} from "../../../../../lib/markets/shipping"

export type MarketShippingStatus = {
  country: string
  purchasable: boolean
  reason: MarketBlockReason | null
}

/** Pure: one row per country, sorted; enabled first is not implied. */
export function marketShippingStatus(
  countries: Iterable<string>
): MarketShippingStatus[] {
  const all = new Set<string>(Object.keys(SHIPPING_RATES))
  for (const c of countries) all.add(c.toLowerCase())
  return [...all].sort().map((country) => {
    const reason = marketBlockReason(country)
    return { country, purchasable: reason === null, reason }
  })
}

/**
 * GET /admin/ac/markets/shipping (B172-06): which markets can be bought and,
 * for the others, why not. Covers every configured rate and every country of a
 * Medusa region, so a region without an enabled rate shows as disabled. Admin
 * authentication is Medusa's default for /admin routes.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
  const { data } = await query.graph({
    entity: "region",
    fields: ["id", "countries.iso_2"],
  })
  const countries: string[] = []
  for (const r of data ?? [])
    for (const c of r?.countries ?? [])
      if (typeof c?.iso_2 === "string") countries.push(c.iso_2)
  res.json({ markets: marketShippingStatus(countries) })
}
