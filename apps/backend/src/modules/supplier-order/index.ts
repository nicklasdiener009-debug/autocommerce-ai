import { Module } from "@medusajs/framework/utils"
import SupplierOrderModuleService from "./service"

export const SUPPLIER_ORDER_MODULE = "supplier_order"

export { SupplierOrderModuleError } from "./errors"
export type { SupplierOrderModuleService }

export default Module(SUPPLIER_ORDER_MODULE, {
  service: SupplierOrderModuleService,
})
