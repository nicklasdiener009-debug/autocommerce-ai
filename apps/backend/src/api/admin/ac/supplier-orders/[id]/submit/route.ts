import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { submitSupplierOrder } from "../../../../../../workflows/supplier-orders/flows"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  submitBody,
} from "../../shared"

/**
 * POST /admin/ac/supplier-orders/:id/submit {store_id, approval_id?} — one
 * submission attempt through governance (admin user). 200 with the outcome;
 * 403 `governance_denied` / `approval_required` (with reasons); 409 for
 * payment, claim, backoff and state refusals.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(submitBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await submitSupplierOrder(req.scope, {
        supplier_order_id: id,
        store_id: body.store_id,
        approval_id: body.approval_id,
        actor,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
