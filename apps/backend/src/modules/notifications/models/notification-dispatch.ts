import { model } from "@medusajs/framework/utils"

/**
 * One row per (subject_id, template): the idempotency record for a
 * notification (docs/architecture/order-notifications.md section 4).
 * subject_id is an order ID (customer emails) or a Medusa payment session ID
 * (operator alerts). Holds no personal data: the recipient and the content
 * are read from Medusa at send time and never stored here.
 */
const NotificationDispatch = model
  .define("ac_notification_dispatch", {
    id: model.id({ prefix: "ndsp" }).primaryKey(),
    template: model.text(),
    subject_id: model.text(),
    status: model
      .enum(["pending", "sending", "retry", "sent", "failed", "skipped"])
      .default("pending"),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime().nullable(),
    /** Lease while status=sending; a crashed sender's row is retried after it. */
    locked_until: model.dateTime().nullable(),
    /** Short reason code only (never a provider message, which may hold an address). */
    last_error: model.text().nullable(),
    /** Provider message ID (SMTP Message-ID) when the provider reports one. */
    external_id: model.text().nullable(),
    sent_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      on: ["subject_id", "template"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    { on: ["status", "next_attempt_at"], where: "deleted_at IS NULL" },
  ])

export default NotificationDispatch
