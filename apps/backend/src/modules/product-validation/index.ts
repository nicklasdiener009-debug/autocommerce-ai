import { Module } from "@medusajs/framework/utils"
import ProductValidationModuleService from "./service"

export const PRODUCT_VALIDATION_MODULE = "product_validation"

export { ProductValidationError } from "./errors"
export { effectiveStatus } from "./rules"
export type { ProductValidationModuleService }

export default Module(PRODUCT_VALIDATION_MODULE, {
  service: ProductValidationModuleService,
})
