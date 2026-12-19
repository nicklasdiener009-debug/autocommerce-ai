import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ORDER_ACCESS_MODULE } from "../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../modules/order-access/service"

export const DEAD_LETTERS_PATH = "/admin/ac/webhook-dead-letters"

const STATUSES = [
  "pending",
  "replaying",
  "replayed",
  "superseded",
  "expired",
] as const

/**
 * GET /admin/ac/webhook-dead-letters?status=pending (admin). Lists stored
 * Stripe events without their payload (it can hold customer data). Unknown
 * status values list pending letters.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = (STATUSES as readonly unknown[]).includes(req.query.status)
    ? (req.query.status as string)
    : "pending"
  const svc = req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const rows = await svc.listStripeDeadLetters(
    { status },
    {
      take: 100,
      order: { created_at: "DESC" },
      select: [
        "id",
        "event_type",
        "reason",
        "related_ref",
        "status",
        "attempts",
        "last_error",
        "created_at",
        "updated_at",
      ],
    }
  )
  res.json({ dead_letters: rows, count: rows.length })
}
