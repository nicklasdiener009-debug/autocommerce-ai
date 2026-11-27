import { MedusaService } from "@medusajs/framework/utils"
import CatalogueImportRun from "./models/catalogue-import-run"

class CatalogueImportModuleService extends MedusaService({
  CatalogueImportRun,
}) {}

export default CatalogueImportModuleService
