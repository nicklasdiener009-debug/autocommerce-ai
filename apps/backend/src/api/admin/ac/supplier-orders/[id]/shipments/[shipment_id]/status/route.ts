import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordShipmentStatus } from "../../../../../../../../workflows/supplier-orders/flows"
import { supplierOrders } from "../../../../../../../../workflows/supplier-orders/steps"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  shipmentStatusBody,
} from "../../../../shared"

/**
 * POST /admin/ac/supplier-orders/:id/shipments/:shipment_id/status — an
 * admin records a shipment status (source `admin`). An update the shipment
 * table does not allow is refused (409 invalid_transition).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const shipment_id = routeId(req, res, "shipment_id")
  if (!shipment_id) return
  const body = parse(shipmentStatusBody, req.body, res)
  if (!body) return
  try {
    const so = await supplierOrders(req.scope).getTrace(
      (await supplierOrders(req.scope).getSupplierOrder(id, body.store_id))
        .order_id,
      body.store_id
    )
    const owns = so.supplier_orders.some(
      (s) => s.id === id && s.shipments.some((x) => x.id === shipment_id)
    )
    if (!owns) {
      res.status(404).json({ code: "not_found", message: "shipment not found" })
      return
    }
    const r = await recordShipmentStatus(req.scope, {
      store_id: body.store_id,
      shipment_id,
      status: body.status,
      source: "admin",
      observed_at: body.observed_at ?? new Date().toISOString(),
      raw_code: body.raw_code ?? null,
      estimated_delivery: body.estimated_delivery ?? null,
      actor,
    })
    res.json({
      shipment: r.shipment,
      applied: r.applied,
      duplicate: r.duplicate,
    })
  } catch (e) {
    sendError(res, e)
  }
}
