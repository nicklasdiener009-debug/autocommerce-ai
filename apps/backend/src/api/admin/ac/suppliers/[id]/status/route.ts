import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  deps,
  notFound,
  parseBody,
  publicSupplier,
  requireUser,
  sendError,
  statusBody,
  validSupplierId,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/:id/status { status: active | paused | disabled }.
 * `failing` is set by the orchestrator only; `configured` only on create.
 * A signed-in admin user only (AG-015-08b): an API key or a deleted user
 * gets 403, and the change is logged with the user id.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  if (!validSupplierId(req.params.id)) return notFound(res)
  const body = parseBody(statusBody, req, res)
  if (!body) return
  try {
    const { ports } = deps(req)
    if (!(await ports.registry.getSupplier(req.params.id))) return notFound(res)
    const s = await ports.registry.setStatus(req.params.id, body.status)
    req.scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .info(
        `[ac.supplier] status_set supplier=${s.id} status=${s.status} actor=${actor}`
      )
    res.json({ supplier: await publicSupplier(ports.registry, s) })
  } catch (e) {
    sendError(res, e)
  }
}
