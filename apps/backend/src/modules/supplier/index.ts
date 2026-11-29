import { Module } from "@medusajs/framework/utils"
import SupplierModuleService from "./service"

export const SUPPLIER_MODULE = "supplier"

export { SupplierRegistryError, secretStatus } from "./registry"
export type { StatusActor } from "./registry"

export default Module(SUPPLIER_MODULE, {
  service: SupplierModuleService,
})
