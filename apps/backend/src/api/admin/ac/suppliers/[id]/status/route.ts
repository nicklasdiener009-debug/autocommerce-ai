import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  deps,
  notFound,
  parseBody,
  publicSupplier,
  sendError,
  statusBody,
  validSupplierId,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/:id/status { status: active | paused | disabled }.
 * `failing` is set by the orchestrator only; `configured` only on create.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  const body = parseBody(statusBody, req, res)
  if (!body) return
  try {
    const { ports } = deps(req)
    if (!(await ports.registry.getSupplier(req.params.id))) return notFound(res)
    const s = await ports.registry.setStatus(req.params.id, body.status)
    res.json({ supplier: publicSupplier(s, ports.registry.secretStatus(s)) })
  } catch (e) {
    sendError(res, e)
  }
}
