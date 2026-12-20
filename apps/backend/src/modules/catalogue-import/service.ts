import { MedusaService } from "@medusajs/framework/utils"
import CatalogueImportRun from "./models/catalogue-import-run"
import ProductHandleRedirect from "./models/product-handle-redirect"

class CatalogueImportModuleService extends MedusaService({
  CatalogueImportRun,
  ProductHandleRedirect,
}) {}

export default CatalogueImportModuleService
