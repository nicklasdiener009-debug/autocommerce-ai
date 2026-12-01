import { Module } from "@medusajs/framework/utils"
import SupplierSyncModuleService from "./service"

export const SUPPLIER_SYNC_MODULE = "supplier_sync"

export default Module(SUPPLIER_SYNC_MODULE, {
  service: SupplierSyncModuleService,
})
