import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { LaunchError } from "../../../../lib/launch/publish/errors"
import { containerLaunchDeps } from "../../../../lib/launch/publish/medusa"
import type {
  LaunchDeps,
  PublicationActor,
} from "../../../../lib/launch/publish/ports"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { ValidationError } from "../../../../lib/validation/run/run"
import { LifecycleError } from "../../../../modules/lifecycle"
import { ProductValidationError } from "../../../../modules/product-validation"
import { StoreLaunchError } from "../../../../modules/store-launch/errors"
import { ROUTE_ID } from "../lifecycle/shared"

/**
 * Store and launch admin API (product-lifecycle.md sections 7.2 and 9).
 * Medusa authenticates every /admin route; the limiters below are wired in
 * middlewares.ts by the lead. Errors follow the `{code, message}` convention.
 */

export const STORES_PATH = "/admin/ac/stores"
export const LAUNCH_PATH = "/admin/ac/launch"

export const storesAdminRateLimit = rateLimit({
  name: "stores_admin_ip",
  limit: () => envInt("STORES_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const launchAdminRateLimit = rateLimit({
  name: "launch_admin_ip",
  limit: () => envInt("LAUNCH_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const launchDeps = (req: MedusaRequest): LaunchDeps =>
  containerLaunchDeps(req.scope)

export const id = z.string().regex(ROUTE_ID)
export const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

type Auth = { actor_id?: string; actor_type?: string }
const authOf = (req: MedusaRequest): Auth | undefined =>
  (req as MedusaRequest & { auth_context?: Auth }).auth_context

/**
 * The store switches, publish, unpublish and rollback are a person's act:
 * only an existing admin user signed in to the admin (`actor_type` `user`).
 * A secret API key gets 403; a token that outlived its user too.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<PublicationActor | undefined> {
  const auth = authOf(req)
  if (
    auth?.actor_type === "user" &&
    typeof auth.actor_id === "string" &&
    ROUTE_ID.test(auth.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return { actor_type: "admin", actor_id: user.id }
  }
  res.status(403).json({
    code: "forbidden",
    message: "this needs a signed-in admin user",
  })
  return undefined
}

/** Coded errors to their status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof LaunchError) {
    res.status(e.status).json({
      code: e.code,
      message: e.message,
      ...(e.details ?? {}),
    })
    return
  }
  if (
    e instanceof StoreLaunchError ||
    e instanceof LifecycleError ||
    e instanceof ValidationError ||
    e instanceof ProductValidationError
  ) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}

/** `?store_id=` of a by-id read (contract 12, AG-015-08c). */
export const storeQuery = z.strictObject({ store_id: id.optional() })

/**
 * Contract 12: a by-id launch or measurement route needs the store it acts
 * for. Without one it answers 400 store_required; a record of another store
 * then answers 404 like an unknown id, so its existence is not disclosed
 * (AG-015-08c, same rule as governance in AG-015-08b). Medusa admin has no
 * per-store roles, so the scope cannot come from the actor.
 */
export function requireStoreScope(
  scope: { store_id?: string },
  res: MedusaResponse
): string | undefined {
  if (scope.store_id !== undefined) return scope.store_id
  res.status(400).json({
    code: "store_required",
    message: "store_id is required",
  })
  return undefined
}
