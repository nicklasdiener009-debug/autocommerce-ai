import { Module } from "@medusajs/framework/utils"
import SupplierCatalogueModuleService from "./service"

export const SUPPLIER_CATALOGUE_MODULE = "supplier_catalogue"

export default Module(SUPPLIER_CATALOGUE_MODULE, {
  service: SupplierCatalogueModuleService,
})
