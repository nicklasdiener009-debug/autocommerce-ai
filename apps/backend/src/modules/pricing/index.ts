import { Module } from "@medusajs/framework/utils"
import PricingModuleService from "./service"

/** Module key (medusa-config entry added at integration). */
export const PRICING_MODULE = "pricing"

export { PricingError } from "./errors"
export type { PricingModuleService }

export default Module(PRICING_MODULE, {
  service: PricingModuleService,
})
