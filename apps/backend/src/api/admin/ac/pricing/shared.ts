import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { PricingError } from "../../../../modules/pricing/errors"
import { ID, PROPOSAL_STATUSES } from "../../../../modules/pricing/rules"
import { StoreLaunchError } from "../../../../modules/store-launch/errors"
import type { Actor } from "../../../../workflows/pricing/propose"

/**
 * Pricing admin API (commerce-operations.md 7.3 and 2.1, brief AG-012-02).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Store scope: every call names its `store_id` and the
 * module filters by it in SQL, so another store's ids answer 404. Routes that
 * decide or act (propose, apply, reject, roll back, run alerts, collect
 * competitor prices, experiments) need a signed-in admin user; a secret API
 * key gets 403.
 */
export const PRICING_PATH = "/admin/ac/pricing"

export const pricingAdminRateLimit = rateLimit({
  name: "pricing_admin_ip",
  limit: () => envInt("PRICING_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

const id = z.string().regex(ID)
const limit = z.coerce.number().int().min(1).max(200).default(50)
const offset = z.coerce.number().int().min(0).max(1_000_000).default(0)

export const storeQuery = z.strictObject({ store_id: id })
export const storeBody = z.strictObject({ store_id: id })
export const proposalsQuery = z.strictObject({
  store_id: id,
  variant_id: id.optional(),
  status: z.enum(PROPOSAL_STATUSES).optional(),
  limit,
  offset,
})
export const historyQuery = z.strictObject({
  store_id: id,
  variant_id: id.optional(),
  limit,
  offset,
})
export const alertsQuery = z.strictObject({
  store_id: id,
  status: z.enum(["open", "resolved"]).optional(),
  limit,
  offset,
})
export const observationsQuery = z.strictObject({
  store_id: id,
  variant_id: id.optional(),
  limit,
})
export const applyBody = z.strictObject({
  store_id: id,
  approval_id: id.optional(),
})
export const collectBody = z.strictObject({
  store_id: id,
  variant_ids: z.array(id).min(1).max(200),
})

export function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  res: MedusaResponse
): T | undefined {
  const r = schema.safeParse(value ?? {})
  if (r.success) return r.data
  const issue = r.error.issues[0]
  res.status(400).json({
    code: "invalid_request",
    message: `${issue.path.join(".") || "body"}: ${issue.message}`.slice(
      0,
      300
    ),
  })
  return undefined
}

export function routeId(
  req: MedusaRequest,
  res: MedusaResponse,
  name: string
): string | undefined {
  const v = req.params[name] ?? ""
  if (ID.test(v)) return v
  res.status(404).json({ code: "not_found", message: "not found" })
  return undefined
}

/**
 * A decision or action needs an existing, signed-in admin user (contract
 * 2.1). A secret API key or a token of a deleted user gets 403.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<Actor | undefined> {
  const auth = (
    req as MedusaRequest & {
      auth_context?: { actor_id?: string; actor_type?: string }
    }
  ).auth_context
  if (
    auth?.actor_type === "user" &&
    typeof auth.actor_id === "string" &&
    ID.test(auth.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return { type: "admin", id: user.id }
  }
  res
    .status(403)
    .json({ code: "forbidden", message: "this needs a signed-in admin user" })
  return undefined
}

/** Coded errors to their status and `{code, message}` (plus details); anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof PricingError) {
    res
      .status(e.status)
      .json({ code: e.code, message: e.message, ...e.details })
    return
  }
  if (e instanceof StoreLaunchError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
