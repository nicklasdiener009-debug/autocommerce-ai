import { Module } from "@medusajs/framework/utils"
import CommerceCeoModuleService from "./service"

/** Runtime commerce CEO records (commerce-operations.md 6.7, 6.8; AG-011-02). */
export const COMMERCE_CEO_MODULE = "commerce_ceo"

export { CommerceCeoError } from "../../lib/commerce-ceo/errors"
export type { CommerceCeoModuleService }

export default Module(COMMERCE_CEO_MODULE, {
  service: CommerceCeoModuleService,
})
