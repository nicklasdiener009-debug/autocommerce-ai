import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { SUPPLIER_STATUSES } from "./statuses"
import {
  deps,
  parseBody,
  publicSupplier,
  sendError,
  supplierWriteBody,
} from "./shared"

/** GET /admin/ac/suppliers[?status=active]: registered suppliers. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  try {
    const { ports } = deps(req)
    const status = req.query.status
    const filter =
      typeof status === "string" && SUPPLIER_STATUSES.includes(status as any)
        ? { status: [status as (typeof SUPPLIER_STATUSES)[number]] }
        : undefined
    const list = await ports.registry.listSuppliers(filter)
    res.json({
      suppliers: list.map((s) =>
        publicSupplier(s, ports.registry.secretStatus(s))
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/suppliers: register (the registry's strict schema; secrets only as *_ref names). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseBody(supplierWriteBody, req, res)
  if (!body) return
  try {
    const { ports } = deps(req)
    const s = await ports.registry.createSupplier(body)
    res
      .status(201)
      .json({ supplier: publicSupplier(s, ports.registry.secretStatus(s)) })
  } catch (e) {
    sendError(res, e)
  }
}
