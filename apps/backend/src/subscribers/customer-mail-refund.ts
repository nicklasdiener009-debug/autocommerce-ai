import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import {
  AC_REFUND_SUCCEEDED,
  scopedSubject,
  sendCustomerMail,
} from "../modules/notifications/container"
import { REFUND_ISSUED } from "../modules/notifications/templates/customer"

/** Refund succeeded (post-purchase flow): e-mail the customer (AG-013-12). Subject = store:refund id. */
export default async function customerMailRefund({
  event,
  container,
}: SubscriberArgs<{ store_id: string; refund_request_id: string }>) {
  const { store_id, refund_request_id } = event.data ?? ({} as any)
  if (typeof store_id !== "string" || typeof refund_request_id !== "string")
    return
  await sendCustomerMail(
    container,
    REFUND_ISSUED,
    scopedSubject(store_id, refund_request_id)
  )
}

export const config: SubscriberConfig = {
  event: AC_REFUND_SUCCEEDED,
  context: { subscriberId: "ac-customer-mail-refund" },
}
