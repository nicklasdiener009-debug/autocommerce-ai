import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { reconcileFinanceWorkflow } from "../../../../../workflows/finance/reconcile"
import { parse } from "../../lifecycle/shared"
import { reconciliationBody, requireUser, sendError } from "../shared"

/**
 * POST /admin/ac/finance/reconciliations (admin user) {store_id, from, to, order_ids?}
 * Runs `recon-v1` now: reads Medusa payment facts (read only), stores the
 * run and its discrepancies, opens one exception per discrepancy.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(reconciliationBody, req.body, res)
  if (!body) return
  const { result, errors } = await reconcileFinanceWorkflow(req.scope).run({
    input: {
      ...body,
      requested_by: user,
      started_at: new Date().toISOString(),
    },
    throwOnError: false,
  })
  if (errors?.length) return sendError(res, errors[0].error)
  res.status(201).json(result)
}
