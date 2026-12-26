import PromotionModule from "@medusajs/medusa/promotion"
import { installPromotionOverrunHonour } from "../../lib/checkout/promotion-overrun"

/**
 * B126-02 (decision F1): a paid order whose promotion ran over its usage
 * limit is honoured at the paid price, with an ops alert, instead of failing
 * completion. Loaded with the other workflow hooks at startup; see
 * lib/checkout/promotion-overrun.ts.
 */
installPromotionOverrunHonour(
  (PromotionModule as unknown as { service: { prototype: unknown } }).service
)
