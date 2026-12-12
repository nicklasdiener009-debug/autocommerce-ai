import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  auditQuery,
  governance,
  parse,
  requireStore,
  requireUser,
  sendError,
} from "../shared"

/**
 * GET /admin/ac/governance/audit?store_id=<id|global>[&actor_id&actor_type
 * &action&from&to&limit&offset]: read-only audit trail, newest first. A
 * signed-in admin user and a store scope are required (API key 403, no scope
 * 400 store_required); rows of other stores are never returned.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(auditQuery, req.query, res)
  if (!q) return
  if (!(await requireUser(req, res))) return
  const scope = requireStore(q, res)
  if (!scope) return
  if (q.from && q.to && q.from > q.to) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "from must not be after to" })
    return
  }
  try {
    const entries = await governance(req).listAuditLog({
      ...q,
      store_id: scope.store_id,
    })
    res.json({ entries, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}
