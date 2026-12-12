import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { agentCatalogueView } from "../../../../../lib/governance/agents"
import { RULES_VERSION } from "../../../../../lib/commerce-ceo/rules"

/** GET /admin/ac/commerce-ceo/agents: the code-only runtime agent catalogue (6.7). Read only. */
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.json({
    rules_version: RULES_VERSION,
    ai: "off",
    agents: agentCatalogueView(),
  })
}
