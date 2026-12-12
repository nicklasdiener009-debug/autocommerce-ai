import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { cancelSupplierOrder } from "../../../../../../workflows/supplier-orders/flows"
import {
  cancelBody,
  parse,
  requireUser,
  routeId,
  sendError,
} from "../../shared"

/**
 * POST /admin/ac/supplier-orders/:id/cancel {store_id, reason_code?} —
 * cancel one supplier order (B111-01, admin user). 200 with `result`:
 * `cancelled` (locally before purchase, or by the supplier; `ledger` says
 * whether cost and refund were booked), `refused` (supplier declined, order
 * back to its status), `parked` (no definite answer; call again to retry)
 * or `conflict` (a parcel was recorded; escalated). 409
 * `supplier_order_in_flight` / `supplier_order_not_cancellable` /
 * `invalid_state`. Repeats are safe.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(cancelBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await cancelSupplierOrder(req.scope, {
        supplier_order_id: id,
        store_id: body.store_id,
        actor,
        reason_code: body.reason_code,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
