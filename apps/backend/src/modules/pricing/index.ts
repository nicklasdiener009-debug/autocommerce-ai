import { Module } from "@medusajs/framework/utils"
import PricingModuleService from "./service"

/**
 * Module key (medusa-config entry added at integration). Not "pricing":
 * that is Medusa's own pricing module (`Modules.PRICING`).
 */
export const PRICING_MODULE = "ac_pricing"

export { PricingError } from "./errors"
export type { PricingModuleService }

export default Module(PRICING_MODULE, {
  service: PricingModuleService,
})
