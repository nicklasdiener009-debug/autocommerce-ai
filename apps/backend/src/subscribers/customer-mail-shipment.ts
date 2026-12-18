import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { sendCustomerMail } from "../modules/notifications/container"
import { ORDER_SHIPPED } from "../modules/notifications/templates/customer"

/** Shipment created: e-mail the customer (AG-013-12). Subject = fulfillment id; a replay sends once. */
export default async function customerMailShipment({
  event,
  container,
}: SubscriberArgs<{ id: string; no_notification?: boolean }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id.startsWith("ful_")) return
  if (event.data?.no_notification === true) return
  await sendCustomerMail(container, ORDER_SHIPPED, id)
}

export const config: SubscriberConfig = {
  event: "shipment.created",
  context: { subscriberId: "ac-customer-mail-shipment" },
}
