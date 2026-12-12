import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ensureInvoice } from "../lib/invoicing/issue"

/**
 * Issues the VAT invoice of a paid order (AG-009-10). Idempotent per order;
 * an unpaid order is skipped here and issued on first download instead.
 * Errors never reach Medusa.
 */
export default async function invoiceOrderPlaced({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const orderId = event.data?.id
  if (typeof orderId !== "string" || !orderId.startsWith("order_")) return
  await ensureInvoice(container, orderId).catch(() => undefined)
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "ac-invoice-order-placed" },
}
