import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { executeRun } from "../../../../../../lib/supplier/orchestrator/run"
import {
  deps,
  notFound,
  parseBody,
  sendError,
  syncBody,
  validSupplierId,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/:id/sync { kind, domain?, content?, confirm_updates? }.
 * Answers with the finished run report (runs are bounded, section 5);
 * 409 `sync_in_progress` while another run of the supplier and domain holds the lock.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  const body = parseBody(syncBody, req, res)
  if (!body) return
  try {
    const run = await executeRun(deps(req), {
      supplier_id: req.params.id,
      kind: body.kind,
      domain: body.domain,
      trigger: "manual",
      upload: body.content,
      confirm_updates: body.confirm_updates,
    })
    res.json({ run })
  } catch (e) {
    sendError(res, e)
  }
}
