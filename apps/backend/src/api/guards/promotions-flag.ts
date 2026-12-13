import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { BELOW_STORE_PRICE_CODE } from "../../lib/store-pricing/price-floor"

/**
 * B146-01 (D-043): promotions are OFF at launch. A promotion can only be
 * created, changed or applied when PROMOTIONS_ENABLED=true is set explicitly.
 * Store carts additionally keep their own refusal (promotion-price-floor.ts)
 * and the checkout floor check, whatever this flag says. If promotions are
 * ever enabled, discounts are rounded per line to whole cents.
 */
export const PROMOTIONS_DISABLED_CODE = "promotions_disabled"
export const PROMOTIONS_DISABLED_MESSAGE =
  "Promotions are switched off (set PROMOTIONS_ENABLED=true to allow them)"

export function promotionsEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env.PROMOTIONS_ENABLED === "true"
}

/** Promo codes in a cart create or update body (any shape that is not empty). */
export function bodyHasPromoCodes(body: unknown): boolean {
  if (!body || typeof body !== "object") return false
  const v = (body as Record<string, unknown>).promo_codes
  if (v === undefined || v === null) return false
  return !(Array.isArray(v) && v.length === 0)
}

export function refuseCartPromoCodes(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (!promotionsEnabled() && bodyHasPromoCodes(req.body)) {
    res.status(409).json({
      code: BELOW_STORE_PRICE_CODE,
      message: "Promotion codes cannot be used in this shop right now",
    })
    return
  }
  next()
}

/** Admin writes to promotions and campaigns (reads stay open). */
export function refuseAdminPromotionWrites(
  _req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (!promotionsEnabled()) {
    res.status(409).json({
      code: PROMOTIONS_DISABLED_CODE,
      message: PROMOTIONS_DISABLED_MESSAGE,
    })
    return
  }
  next()
}
