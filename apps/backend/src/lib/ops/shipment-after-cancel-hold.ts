import { EXCEPTION_PORT_KEY } from "./exception-port"

/**
 * Refund hold for a parcel shipped after a supplier cancel (IR-W2-131 M2).
 * While a `cancellation_conflict` / `shipment_after_cancel` exception is open
 * on an order, the goods may be with the customer, so no refund for the
 * order is sent (governed refund flow and Medusa's admin payment refund
 * route) until an admin resolves or dismisses it. Order-level: refunds carry
 * no lines.
 */
export const SHIPMENT_AFTER_CANCEL = "shipment_after_cancel"
export const REFUND_HELD_CODE = "refund_held"
export const REFUND_HELD_MESSAGE =
  "A parcel shipped for a cancelled supplier order; resolve its cancellation_conflict exception before refunding."

type Reader = {
  listOpenForOrder(
    order_id: string,
    filter: { kind: "cancellation_conflict"; reason_code: string }
  ): Promise<{ id: string }[]>
}

/**
 * The id of the open hold exception, or null. A container without the
 * exception module (or a test double without `listOpenForOrder`) holds
 * nothing; a read error propagates, so callers fail closed.
 */
export async function shipmentAfterCancelHold(
  scope: { resolve(key: string): unknown },
  order_id: string
): Promise<string | null> {
  let reader: Partial<Reader> | undefined
  try {
    reader = scope.resolve(EXCEPTION_PORT_KEY) as Partial<Reader> | undefined
  } catch {
    return null
  }
  if (!reader || typeof reader.listOpenForOrder !== "function") return null
  const open = await reader.listOpenForOrder(order_id, {
    kind: "cancellation_conflict",
    reason_code: SHIPMENT_AFTER_CANCEL,
  })
  return open[0]?.id ?? null
}
