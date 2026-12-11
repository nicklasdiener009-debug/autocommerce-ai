import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { catalogueView } from "../../../../../lib/governance/catalogue"
import { POLICY_VERSION } from "../../../../../lib/governance/policy"

/** GET /admin/ac/governance/catalogue: the frozen action catalogue (6.6). */
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.json({ policy_version: POLICY_VERSION, ...catalogueView() })
}
