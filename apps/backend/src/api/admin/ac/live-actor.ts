import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * For routes that record who acted (`actorOf`) and also accept a secret API
 * key: a user token must name a user that still exists, so the audit trail
 * never names a deleted user (AG-015-08b, IR-W2-45 L2). An API key passes.
 * Answers 403 and returns false otherwise.
 */
export async function refuseDeletedUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<boolean> {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  if (auth?.actor_type !== "user") return true
  if (typeof auth.actor_id === "string" && USER_ID.test(auth.actor_id)) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return true
  }
  res
    .status(403)
    .json({ code: "forbidden", message: "this user no longer exists" })
  return false
}
