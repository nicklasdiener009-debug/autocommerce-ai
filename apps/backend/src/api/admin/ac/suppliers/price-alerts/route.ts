import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, intQuery, sendError, validSupplierId } from "../shared"

/** GET /admin/ac/suppliers/price-alerts[?status=open&supplier_id]: cost changes to review. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = req.query.status
  const sid = req.query.supplier_id
  if (
    (status !== undefined && status !== "open" && status !== "acknowledged") ||
    (sid !== undefined && !validSupplierId(sid))
  ) {
    res.status(400).json({ code: "invalid_request", message: "invalid filter" })
    return
  }
  try {
    const alerts = await deps(req).ports.offers.listPriceAlerts({
      status: status as "open" | "acknowledged" | undefined,
      supplier_id: sid as string | undefined,
      take: intQuery(req.query.limit, 50, 1, 200),
    })
    res.json({ alerts })
  } catch (e) {
    sendError(res, e)
  }
}
