import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { ORDER_OPS_STATUSES } from "../../../../lib/order-ops/states"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { OrderOpsError } from "../../../../modules/order-ops/errors"
import type { Actor } from "../../../../modules/order-ops/service"

/**
 * Order operations admin API (commerce-operations.md 4.1, 4.8, 2.1).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Store scope: every call names its `store_id` and the
 * module filters by it in SQL, so another store's ids answer 404. Routes
 * that act (advance, resume, send a notice) need a signed-in admin user; a
 * secret API key gets 403.
 */
export const ORDER_OPS_PATH = "/admin/ac/order-ops"

export const orderOpsAdminRateLimit = rateLimit({
  name: "order_ops_admin_ip",
  limit: () => envInt("ORDER_OPS_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/
const id = z.string().regex(ROUTE_ID)

export const listQuery = z.strictObject({
  store_id: id,
  status: z.enum(ORDER_OPS_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
})
export const storeQuery = z.strictObject({ store_id: id })
export const storeBody = z.strictObject({ store_id: id })
export const CANCEL_DECISIONS = ["approve", "decline"] as const
/** An admin decides a customer's cancellation request (AG-016-03). */
export const cancelDecisionBody = z.strictObject({
  store_id: id,
  decision: z.enum(CANCEL_DECISIONS),
  reason_code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  approval_id: id.optional(),
})
export const sendBody = z.strictObject({
  store_id: id,
  approval_id: id.optional(),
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
  if (ROUTE_ID.test(v)) return v
  res.status(404).json({ code: "not_found", message: "not found" })
  return undefined
}

/** An action needs an existing, signed-in admin user (contract 2.1); API keys and deleted users get 403. */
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
    ROUTE_ID.test(auth.actor_id)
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

/**
 * The named store must exist (contract 12: wave 2 routes check it; until
 * `store_profile` is on main a store is a sales channel, contract 2.3).
 * 404 `store_not_found` otherwise. The store key partitions data; it is not
 * an authorization boundary.
 */
export async function requireStore(
  req: MedusaRequest,
  res: MedusaResponse,
  store_id: string
): Promise<boolean> {
  const [channel] = await req.scope
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ id: store_id }, { take: 1, select: ["id"] })
  if (channel) return true
  res.status(404).json({ code: "store_not_found", message: "store not found" })
  return false
}

/** Coded errors to their status and `{code, message}`; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof OrderOpsError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
