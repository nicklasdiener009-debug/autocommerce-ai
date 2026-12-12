import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { sendCustomerMail } from "../modules/notifications/container"
import { ORDER_CANCELLED } from "../modules/notifications/templates/customer"

/** Order canceled: e-mail the customer (AG-013-12). Subject = order id; only for paid orders. */
export default async function customerMailOrderCanceled({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id.startsWith("order_")) return
  await sendCustomerMail(container, ORDER_CANCELLED, id)
}

export const config: SubscriberConfig = {
  event: "order.canceled",
  context: { subscriberId: "ac-customer-mail-order-canceled" },
}
