import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { AC_REFUND_SUCCEEDED } from "../modules/notifications/customer-container"
import { ensureCreditNote } from "../lib/invoicing/issue"

/** A refund succeeded: issue its credit note once (AG-009-10). Errors never propagate. */
export default async function invoiceRefundSucceeded({
  event,
  container,
}: SubscriberArgs<{ store_id: string; refund_request_id: string }>) {
  const { store_id, refund_request_id } = event.data ?? ({} as any)
  if (typeof store_id !== "string" || typeof refund_request_id !== "string")
    return
  await ensureCreditNote(container, store_id, refund_request_id).catch(
    () => undefined
  )
}

export const config: SubscriberConfig = {
  event: AC_REFUND_SUCCEEDED,
  context: { subscriberId: "ac-invoice-refund-succeeded" },
}
