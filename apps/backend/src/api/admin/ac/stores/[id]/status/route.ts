import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { STORE_STATUSES } from "../../../../../../lib/store-registry"
import { registry, storeView } from "../../../../../../workflows/store-registry"
import { parse, pathId, requireUser, sendError } from "../../shared"

const body = z.strictObject({
  to: z.enum(STORE_STATUSES),
  expected_version: z.number().int().min(1).optional(),
})

/**
 * POST /admin/ac/stores/:id/status {to, expected_version?} (admin user):
 * draft ↔ staging, pause, back to staging, archive. `active` is 409
 * `activation_requires_governance` (use /activate).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = pathId(req, res)
  if (!id) return
  const b = parse(body, req.body, res)
  if (!b) return
  try {
    await storeView(req.scope, id)
    res.json({
      store: await registry(req.scope).changeStatus(
        id,
        b.to,
        actor,
        b.expected_version
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
