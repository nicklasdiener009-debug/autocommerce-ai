import { MedusaService } from "@medusajs/framework/utils"
import ProductQualityScore from "./models/product-quality-score"
import SupplierSyncCheckpoint from "./models/supplier-sync-checkpoint"
import SupplierSyncEvent from "./models/supplier-sync-event"
import SupplierSyncRun from "./models/supplier-sync-run"

/**
 * Storage of the supplier sync orchestrator (supplier-pipeline.md sections
 * 11 and 12). Only the orchestrator and the admin read routes use it, through
 * `serviceStore` (store.ts).
 */
class SupplierSyncModuleService extends MedusaService({
  SupplierSyncRun,
  SupplierSyncCheckpoint,
  SupplierSyncEvent,
  ProductQualityScore,
}) {}

export default SupplierSyncModuleService
