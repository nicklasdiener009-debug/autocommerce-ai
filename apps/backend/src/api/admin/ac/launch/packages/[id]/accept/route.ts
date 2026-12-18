import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { acceptLaunch } from "../../../../../../../lib/launch/publish/package"
import { ROUTE_ID, notFound, parse } from "../../../../lifecycle/shared"
import { actorOf } from "../../../../research/shared"
import { id, launchDeps, requireStoreScope, sendError } from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

/** store_id is required (400 store_required); another store's package is 404. */
const body = z.strictObject({ approval_id: id, store_id: id.optional() })

/**
 * POST /admin/ac/launch/packages/:id/accept {approval_id, store_id}: records a decided
 * launch approval. Re-checks the package's evidence and the approval, then
 * moves the record 5 → 6 (evidence_ref = package ID); a record in 6 or 7
 * stays where it is.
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
    res.json(
      await acceptLaunch(
        launchDeps(req),
        pid,
        input.approval_id,
        actorOf(req),
        store_id
      )
    )
  } catch (e) {
    sendError(res, e)
  }
}
