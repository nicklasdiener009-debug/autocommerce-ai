import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { AC_REFUND_SUCCEEDED } from "../modules/notifications/customer-container"
import { InvoiceError } from "../lib/invoicing/document"
import { ensureCreditNote } from "../lib/invoicing/issue"
import { formatLog } from "../lib/log"

/**
 * A refund succeeded: issue its credit note once (AG-009-10). The event is
 * emitted once per booking, so a failure is logged with its code and a
 * transient one (not a coded InvoiceError) is rethrown for the bus to retry.
 * A coded refusal stays open and is picked up by the order's reconcile path
 * (store and admin list routes, admin POST /admin/ac/invoices/reconcile).
 */
export default async function invoiceRefundSucceeded({
  event,
  container,
}: SubscriberArgs<{ store_id: string; refund_request_id: string }>) {
  const { store_id, refund_request_id } = event.data ?? ({} as any)
  if (typeof store_id !== "string" || typeof refund_request_id !== "string")
    return
  try {
    await ensureCreditNote(container, store_id, refund_request_id)
  } catch (e) {
    const code = e instanceof InvoiceError ? e.code : "transient"
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        formatLog("invoicing", "credit_note.failed", {
          refund_request_id,
          code,
        })
      )
    if (!(e instanceof InvoiceError)) throw e
  }
}

export const config: SubscriberConfig = {
  event: AC_REFUND_SUCCEEDED,
  context: { subscriberId: "ac-invoice-refund-succeeded" },
}
