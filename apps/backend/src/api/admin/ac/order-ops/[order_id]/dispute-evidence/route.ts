import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { collectEvidenceInput } from "../../../../../../lib/disputes/collect"
import {
  buildEvidencePack,
  renderEvidenceText,
} from "../../../../../../lib/disputes/evidence-pack"
import { INVOICING_MODULE } from "../../../../../../modules/invoicing"
import { AC_NOTIFICATIONS_MODULE } from "../../../../../../modules/notifications"
import { SUPPLIER_ORDER_MODULE } from "../../../../../../modules/supplier-order"
import {
  ROUTE_ID,
  parse,
  requireStore,
  requireUser,
  routeId,
} from "../../shared"

const query = z.strictObject({
  store_id: z.string().regex(ROUTE_ID),
  format: z.enum(["json", "text"]).default("json"),
})

/**
 * GET /admin/ac/order-ops/:order_id/dispute-evidence?store_id&format=json|text
 * (B139-02, docs/operations/dispute-runbook.md). Read-only evidence pack for
 * a chargeback reply; it contains the order's customer data, so a signed-in
 * admin user is required (API keys 403). 404 for another store's order.
 * Never cached. Nothing is sent to Stripe.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const q = parse(query, req.query, res)
  if (!q) return
  if (!(await requireUser(req, res))) return
  if (!(await requireStore(req, res, q.store_id))) return
  const input = await collectEvidenceInput(req.scope, order_id, q.store_id, {
    supplierOrder: SUPPLIER_ORDER_MODULE,
    notifications: AC_NOTIFICATIONS_MODULE,
    invoicing: INVOICING_MODULE,
  })
  if (!input) {
    res.status(404).json({ code: "not_found", message: "not found" })
    return
  }
  const pack = buildEvidencePack(input)
  res.setHeader("Cache-Control", "no-store")
  if (q.format === "text") {
    res.setHeader("Content-Type", "text/plain; charset=utf-8")
    res.status(200).send(renderEvidenceText(pack))
    return
  }
  res.json(pack)
}
