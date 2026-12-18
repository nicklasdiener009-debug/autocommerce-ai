import { MedusaService } from "@medusajs/framework/utils"
import ResearchAssumption from "./models/research-assumption"
import ResearchCandidate from "./models/research-candidate"
import ResearchReport from "./models/research-report"
import ResearchRunLock from "./models/research-run-lock"
import ResearchScore from "./models/research-score"

/**
 * Product research storage (product-lifecycle.md section 5.2). The rules
 * live in src/lib/research; this module only stores candidates, scores,
 * assumptions and reports. Lifecycle events are written through the shared
 * `lifecycle` module, never here.
 */
class ProductResearchModuleService extends MedusaService({
  ResearchCandidate,
  ResearchScore,
  ResearchAssumption,
  ResearchReport,
  ResearchRunLock,
}) {}

export default ProductResearchModuleService
