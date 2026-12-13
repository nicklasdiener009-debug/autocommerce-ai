import type { SupplierOrderErrorOutcome } from "./errors"

/**
 * Supplier order connector framework (commerce-operations.md 4.3, frozen v1).
 * Every response a connector returns has passed the zod schemas in
 * ./schemas before it reaches the caller. No personal data travels in these
 * types: a live connector that needs the delivery address resolves it at send
 * time inside its own adapter (no live connector exists in this programme).
 */
export const ORDER_CAPABILITIES = [
  "create_order",
  "get_order",
  "find_by_idempotency_key",
  "cancel_order",
  "get_fulfilments",
  "get_tracking",
  "request_return",
  "get_refund_info",
] as const
export type OrderCapability = (typeof ORDER_CAPABILITIES)[number]

export type ConnectorKind = "live" | "simulation"

export type SupplierOrderRequestLine = {
  /** supplier_order_item id */
  line_ref: string
  supplier_variant_ref: string
  quantity: number
  expected_cost_minor: number
}

export type SupplierOrderRequest = {
  supplier_order_id: string
  /** Medusa order id (a reference, not personal data). */
  order_ref: string
  currency: string
  destination_country: string
  lines: SupplierOrderRequestLine[]
}

export type SupplierOrderAck = {
  external_order_ref: string
  status: "accepted"
  confirmed_cost_minor: number
  currency: string
  accepted_at: string
}

export type SupplierOrderSnapshot = {
  external_order_ref: string
  idempotency_key: string | null
  status: "accepted" | "processing" | "shipped" | "cancelled" | "rejected"
  confirmed_cost_minor: number | null
  currency: string
}

export type SupplierFulfilment = {
  external_shipment_ref: string
  lines: { supplier_variant_ref: string; quantity: number }[]
  carrier_code: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string
}

export type SupplierTrackingStatus =
  | "pending"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "exception"
  | "lost"
  | "returned_to_sender"

export type SupplierTracking = {
  external_shipment_ref: string
  status: SupplierTrackingStatus
  observed_at: string
  raw_code: string | null
  estimated_delivery: string | null
}

export type SupplierReturnRequest = {
  external_order_ref: string
  lines: { supplier_variant_ref: string; quantity: number }[]
  reason_code: string
}

export type SupplierReturnAck = {
  external_return_ref: string
  status: "requested" | "authorised" | "refused"
}

export type SupplierRefundInfo = {
  external_refund_ref: string
  amount_minor: number
  currency: string
  status: "pending" | "succeeded" | "failed"
}

export interface SupplierOrderConnector {
  id: string
  kind: ConnectorKind
  /** Unsupported = false; the method then throws capability_unsupported. */
  capabilities: Record<OrderCapability, boolean>
  createOrder(
    req: SupplierOrderRequest,
    opts: { idempotency_key: string; timeout_ms: number }
  ): Promise<SupplierOrderAck>
  getOrder(ref: {
    external_order_ref?: string
    idempotency_key?: string
  }): Promise<SupplierOrderSnapshot | null>
  /**
   * Must be idempotent per external_order_ref (IR-W2-99 L4): after a timeout
   * the cancel path asks again. `refunded_minor` is the amount the supplier
   * refunds when it says; without it the refund is booked `pending` at the
   * confirmed cost until a supplier amount confirms it.
   */
  cancelOrder(ref: { external_order_ref: string }): Promise<{
    outcome: "cancelled" | "refused" | "unknown"
    refunded_minor?: number
  }>
  getFulfilments(ref: {
    external_order_ref: string
  }): Promise<SupplierFulfilment[]>
  getTracking(ref: { external_order_ref: string }): Promise<SupplierTracking[]>
  requestReturn(req: SupplierReturnRequest): Promise<SupplierReturnAck>
  getRefundInfo(ref: {
    external_order_ref: string
  }): Promise<SupplierRefundInfo[]>
}

export type { SupplierOrderErrorOutcome }
