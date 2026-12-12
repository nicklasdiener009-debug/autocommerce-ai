import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ensureInvoice } from "../lib/invoicing/issue"
import { formatLog } from "../lib/log"

/**
 * Issues the VAT invoice of a paid order (AG-009-10). Idempotent per order;
 * an unpaid order is skipped here and issued on first request instead. Every
 * other failure is logged (the lazy path retries); errors never reach Medusa.
 */
export default async function invoiceOrderPlaced({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const orderId = event.data?.id
  if (typeof orderId !== "string" || !orderId.startsWith("order_")) return
  await ensureInvoice(container, orderId).catch((e) => {
    const code = (e as { code?: string })?.code ?? "error"
    if (code === "not_paid") return
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        formatLog("invoicing", "invoice.failed", { order_id: orderId, code })
      )
  })
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "ac-invoice-order-placed" },
}
