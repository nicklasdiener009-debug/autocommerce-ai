import { Module } from "@medusajs/framework/utils"
import SupplierOfferModuleService from "./service"

export const SUPPLIER_OFFER_MODULE = "supplier_offer"

export default Module(SUPPLIER_OFFER_MODULE, {
  service: SupplierOfferModuleService,
})
