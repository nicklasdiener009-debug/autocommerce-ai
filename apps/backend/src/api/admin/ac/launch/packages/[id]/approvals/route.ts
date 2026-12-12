import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { requestPackageApproval } from "../../../../../../../lib/launch/publish/package"
import { ROUTE_ID, notFound, parse } from "../../../../lifecycle/shared"
import { actorOf } from "../../../../research/shared"
import { id, launchDeps, requireStoreScope, sendError } from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

const body = z.strictObject({
  subject_type: z.enum(["launch", "publication"]),
  /** At most 30 days ahead (D-028); default 7 days. */
  expires_at: z.string().datetime({ offset: true }).optional(),
  /** Required (400 store_required); another store's package is 404. */
  store_id: id.optional(),
})

/**
 * POST /admin/ac/launch/packages/:id/approvals {subject_type, store_id, expires_at?}:
 * requests a `launch` approval for the package or a `publication` approval
 * for its product and store, both bound to the package's evidence hash.
 * Any admin actor may request; deciding stays on
 * POST /admin/ac/approvals/:id/decision (signed-in user only).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const pid = req.params.id ?? ""
  if (!ROUTE_ID.test(pid)) return notFound(res, "package")
  const input = parse(body, req.body, res)
  if (!input) return
  const store_id = requireStoreScope(input, res)
  if (!store_id) return
  try {
    const approval = await requestPackageApproval(
      launchDeps(req),
      pid,
      input.subject_type,
      actorOf(req),
      input.expires_at,
      store_id
    )
    res.status(201).json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
