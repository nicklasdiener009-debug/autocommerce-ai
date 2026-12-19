import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { refuseDeletedUser } from "../../../live-actor"
import { replayDeadLetter } from "../../../../../../lib/webhook-replay"

const EVENT_ID = /^evt_[A-Za-z0-9_]{1,200}$/

/**
 * POST /admin/ac/webhook-dead-letters/:id/replay (signed-in admin user, no API
 * keys). Replaying a processed event is a no-op (200, code already_replayed).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const auth = (req as any).auth_context
  if (auth?.actor_type !== "user") {
    res.status(403).json({ code: "forbidden", message: "admin user required" })
    return
  }
  if (!(await refuseDeletedUser(req, res))) return
  const id = String(req.params.id ?? "")
  if (!EVENT_ID.test(id)) {
    res.status(400).json({ code: "invalid_id", message: "Invalid event id" })
    return
  }
  try {
    const out = await replayDeadLetter(
      req.scope as any,
      id,
      process.env.STRIPE_WEBHOOK_SECRET
    )
    const status =
      out.result === "refused"
        ? 409
        : out.result === "still_failing"
          ? 422
          : 200
    res.status(status).json(out)
  } catch (e) {
    const notFound = /not found|does not exist/i.test(
      String((e as Error)?.message)
    )
    res
      .status(notFound ? 404 : 500)
      .json({
        code: notFound ? "not_found" : "unavailable",
        message: "Replay failed",
      })
  }
}
