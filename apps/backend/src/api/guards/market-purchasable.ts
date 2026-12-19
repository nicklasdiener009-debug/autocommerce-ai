import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  MARKET_NOT_PURCHASABLE_CODE,
  isMarketPurchasable,
} from "../../lib/markets/shipping"

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

const norm = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim().toLowerCase() : null

/**
 * B172-06: fail-closed markets. A store cart that names a country (body
 * country codes, the region it is created in, or the cart's own stored region
 * and addresses) must name one with an enabled shipping rate; otherwise the
 * call is refused with 422 `market_not_purchasable` before Medusa runs. Fail
 * closed: a lookup error refuses the call (500), it never lets it through.
 * The checkout start route repeats the check on the stored cart.
 */
export async function refuseUnpurchasableMarket(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const body = (req.body ?? {}) as Record<string, any>
    const countries = new Set<string>()
    for (const v of [
      body.country_code,
      body.shipping_address?.country_code,
      body.billing_address?.country_code,
    ]) {
      const c = norm(v)
      if (c) countries.add(c)
    }
    const query = req.scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    if (typeof body.region_id === "string") {
      const { data } = await query.graph({
        entity: "region",
        fields: ["id", "countries.iso_2"],
        filters: { id: body.region_id },
      })
      for (const r of data) {
        for (const c of r?.countries ?? []) {
          const n = norm(c?.iso_2)
          if (n) countries.add(n)
        }
      }
    }
    const cartId = req.params?.id
    if (cartId) {
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "id",
          "region.countries.iso_2",
          "shipping_address.country_code",
        ],
        filters: { id: cartId },
      })
      for (const cart of data) {
        for (const c of cart?.region?.countries ?? []) {
          const n = norm(c?.iso_2)
          if (n) countries.add(n)
        }
        const n = norm(cart?.shipping_address?.country_code)
        if (n) countries.add(n)
      }
    }
    for (const c of countries) {
      if (!isMarketPurchasable(c)) {
        res.status(422).json({
          code: MARKET_NOT_PURCHASABLE_CODE,
          message: "No shipping rate is enabled for this market",
        })
        return
      }
    }
    next()
  } catch {
    res
      .status(500)
      .json({ code: "market_check_failed", message: "Market check failed" })
  }
}
