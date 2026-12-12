import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordShipment } from "../../../../../../workflows/supplier-orders/flows"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  shipmentBody,
} from "../../shared"

/**
 * POST /admin/ac/supplier-orders/:id/shipments — an admin records a parcel
 * the supplier reported outside the connector (source `admin`). Tracking
 * URLs outside the carrier allow-list are dropped and recorded as rejected.
 * `idempotency_key` is required: a repeat with the same key returns the
 * first parcel (200) instead of recording a second one.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(shipmentBody, req.body, res)
  if (!body) return
  try {
    const r = await recordShipment(req.scope, {
      supplier_order_id: id,
      store_id: body.store_id,
      source: "admin",
      external_shipment_ref: `admin:${body.idempotency_key}`,
      carrier_code: body.carrier_code ?? null,
      tracking_number: body.tracking_number ?? null,
      tracking_url: body.tracking_url ?? null,
      status: body.status,
      observed_at: body.observed_at ?? new Date().toISOString(),
      estimated_delivery: body.estimated_delivery ?? null,
      estimated_delivery_source: body.estimated_delivery ? "admin" : null,
      items: body.items,
      actor,
    })
    res
      .status(r.created ? 201 : 200)
      .json({ shipment: r.shipment, supplier_order: r.order })
  } catch (e) {
    sendError(res, e)
  }
}
