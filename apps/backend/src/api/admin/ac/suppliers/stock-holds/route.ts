import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, intQuery, sendError, validSupplierId } from "../shared"

const STATUSES = ["open", "acknowledged", "closed"] as const

/**
 * GET /admin/ac/suppliers/stock-holds[?status=open&supplier_id]: stock feeds
 * held by the `stock_mass_zero` guard (B130-08). Counts only, no feed.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = req.query.status
  const sid = req.query.supplier_id
  if (
    (status !== undefined &&
      !(STATUSES as readonly unknown[]).includes(status)) ||
    (sid !== undefined && !validSupplierId(sid))
  ) {
    res.status(400).json({ code: "invalid_request", message: "invalid filter" })
    return
  }
  try {
    const holds = await deps(req).ports.offers.listStockHolds({
      status: status as (typeof STATUSES)[number] | undefined,
      supplier_id: sid as string | undefined,
      take: intQuery(req.query.limit, 50, 1, 200),
    })
    res.json({ holds })
  } catch (e) {
    sendError(res, e)
  }
}
