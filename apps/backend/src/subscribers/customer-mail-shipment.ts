import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { MedusaContainer } from "@medusajs/framework/types"
import { AC_NOTIFICATIONS_MODULE } from "../modules/notifications"
import { sendCustomerMail } from "../modules/notifications/container"
import { ORDER_SHIPPED } from "../modules/notifications/templates/customer"

/** Shipment created: e-mail the customer (AG-013-12). Subject = fulfillment id; a replay sends once. */
export default async function customerMailShipment({
  event,
  container,
}: SubscriberArgs<{ id: string; no_notification?: boolean }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id.startsWith("ful_")) return
  if (event.data?.no_notification === true) {
    await suppress(container, id)
    return
  }
  await sendCustomerMail(container, ORDER_SHIPPED, id)
}

export const config: SubscriberConfig = {
  event: "shipment.created",
  context: { subscriberId: "ac-customer-mail-shipment" },
}

/**
 * Marks the suppressed mail as `skipped`, so the recovery sweep (B140-05b G4)
 * does not send it later. Never throws.
 */
async function suppress(container: MedusaContainer, id: string) {
  try {
    await container
      .resolve<{
        recordSuppressed(t: string, s: string, r: string): Promise<void>
      }>(AC_NOTIFICATIONS_MODULE)
      .recordSuppressed(ORDER_SHIPPED, id, "no_notification")
  } catch {
    // store down: the sweep may send it later (accepted, rare)
  }
}
