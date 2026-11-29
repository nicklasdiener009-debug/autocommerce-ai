import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  deps,
  notFound,
  parseBody,
  publicSupplier,
  sendError,
  supplierWriteBody,
  validSupplierId,
} from "../shared"

/** GET /admin/ac/suppliers/:id */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  try {
    const { ports } = deps(req)
    const s = await ports.registry.getSupplier(req.params.id)
    if (!s) return notFound(res)
    res.json({ supplier: publicSupplier(s, ports.registry.secretStatus(s)) })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/suppliers/:id: edit (strict registry schema; the id never changes). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  const body = parseBody(supplierWriteBody, req, res)
  if (!body) return
  try {
    const { ports } = deps(req)
    if (!(await ports.registry.getSupplier(req.params.id))) return notFound(res)
    const s = await ports.registry.updateSupplier(req.params.id, body)
    res.json({ supplier: publicSupplier(s, ports.registry.secretStatus(s)) })
  } catch (e) {
    sendError(res, e)
  }
}
