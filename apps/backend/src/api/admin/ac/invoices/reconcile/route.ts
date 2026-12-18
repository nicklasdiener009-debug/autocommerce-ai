import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { ensureCreditNotesForOrder } from "../../../../../lib/invoicing/issue"
import {
  parse,
  requireStore,
  requireUser,
  ROUTE_ID,
} from "../../order-ops/shared"

const id = z.string().regex(ROUTE_ID)
const body = z.strictObject({ store_id: id, order_id: id })

/**
 * POST /admin/ac/invoices/reconcile {store_id, order_id}: issues the credit
 * notes still missing for the order's succeeded refunds (recovery path;
 * idempotent). Needs a signed-in admin user.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Authenticate before validating: a bad caller learns nothing about the body.
  if (!(await requireUser(req, res))) return
  const b = parse(body, req.body, res)
  if (!b) return
  if (!(await requireStore(req, res, b.store_id))) return
  res.json(await ensureCreditNotesForOrder(req.scope, b.store_id, b.order_id))
}
