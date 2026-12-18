import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import {
  AC_RETURN_STATE_CHANGED,
  returnTemplateFor,
  scopedSubject,
  sendCustomerMail,
} from "../modules/notifications/container"

/** Return approved, rejected or received (post-purchase flow): e-mail the customer (AG-013-12). */
export default async function customerMailReturn({
  event,
  container,
}: SubscriberArgs<{
  store_id: string
  return_request_id: string
  status: string
}>) {
  const { store_id, return_request_id, status } = event.data ?? ({} as any)
  const template = returnTemplateFor(status)
  if (
    !template ||
    typeof store_id !== "string" ||
    typeof return_request_id !== "string"
  )
    return
  await sendCustomerMail(
    container,
    template,
    scopedSubject(store_id, return_request_id)
  )
}

export const config: SubscriberConfig = {
  event: AC_RETURN_STATE_CHANGED,
  context: { subscriberId: "ac-customer-mail-return" },
}
