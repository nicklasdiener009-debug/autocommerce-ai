import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import {
  AC_PRIVACY_COMPLETED,
  scopedSubject,
  sendCustomerMail,
} from "../modules/notifications/container"
import { PRIVACY_COMPLETED } from "../modules/notifications/templates/customer"

/** Privacy request completed: tell the requester (AG-013-12). Subject = store:request id. */
export default async function customerMailPrivacy({
  event,
  container,
}: SubscriberArgs<{ store_id: string; request_id: string }>) {
  const { store_id, request_id } = event.data ?? ({} as any)
  if (typeof store_id !== "string" || typeof request_id !== "string") return
  await sendCustomerMail(
    container,
    PRIVACY_COMPLETED,
    scopedSubject(store_id, request_id)
  )
}

export const config: SubscriberConfig = {
  event: AC_PRIVACY_COMPLETED,
  context: { subscriberId: "ac-customer-mail-privacy" },
}
