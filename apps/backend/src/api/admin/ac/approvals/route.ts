import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import {
  approvalsQuery,
  lifecycle,
  parse,
  sendError,
} from "../lifecycle/shared"

/**
 * GET /admin/ac/approvals[?subject_type&subject_id&store_id&decision&limit&offset]:
 * newest first; `store_id` limits to that store's approvals (unknown store:
 * 400 `store_not_found`; omitted: all stores); `decision` is as read now (expired past `expires_at`).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(approvalsQuery, req.query, res)
  if (!q) return
  try {
    if (q.store_id !== undefined) {
      const [channel] = await req.scope
        .resolve(Modules.SALES_CHANNEL)
        .listSalesChannels({ id: q.store_id }, { take: 1, select: ["id"] })
      if (!channel) {
        res
          .status(400)
          .json({ code: "store_not_found", message: "store not found" })
        return
      }
    }
    const { limit = 50, offset = 0, ...filter } = q
    const { approvals, count } = await lifecycle(req).listApprovals(filter, {
      limit,
      offset,
    })
    res.json({ approvals, count, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}
