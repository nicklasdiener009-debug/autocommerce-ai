import { Module } from "@medusajs/framework/utils"
import MarketingOpsModuleService from "./service"

export const MARKETING_OPS_MODULE = "marketing_ops"

export { MarketingOpsError } from "./errors"
export type { MarketingOpsModuleService }

export default Module(MARKETING_OPS_MODULE, {
  service: MarketingOpsModuleService,
})
