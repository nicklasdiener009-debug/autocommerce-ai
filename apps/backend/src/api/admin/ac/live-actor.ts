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
  // the middleware already looked the user up: do not query twice (IR-W2-66 L2)
  const checked = req as MedusaRequest & { ac_live_user_id?: string }
  if (checked.ac_live_user_id && checked.ac_live_user_id === auth.actor_id) {
    return true
  }
  if (typeof auth.actor_id === "string" && USER_ID.test(auth.actor_id)) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) {
      checked.ac_live_user_id = auth.actor_id
      return true
    }
  }
  res
    .status(403)
    .json({ code: "forbidden", message: "this user no longer exists" })
  return false
}

/** Every custom admin route (`/admin/ac/*`), wired in middlewares.ts. */
export const ADMIN_AC_PATH = "/admin/ac/*"

/**
 * Middleware on every `/admin/ac` route (AG-015-27): resolves the actor
 * before any handler reads the store scope, query or body, so a token of a
 * user that no longer exists always gets 403 and never a 400 or 404 that
 * tells it something about the route. Medusa's `authenticate` has already
 * run (401 without valid credentials); an API key passes here, and decision
 * routes refuse it with their own `requireUser` as their first step.
 */
export async function liveAdminActor(
  req: MedusaRequest,
  res: MedusaResponse,
  next: (err?: unknown) => void
): Promise<void> {
  try {
    // Medusa's authenticate always sets auth_context; if it is missing the
    // chain is broken, so fail closed (IR-W2-66 L1).
    if (!(req as MedusaRequest & { auth_context?: unknown }).auth_context) {
      res.status(401).json({ code: "unauthorized", message: "unauthorized" })
      return
    }
    if (await refuseDeletedUser(req, res)) next()
  } catch (e) {
    next(e)
  }
}
