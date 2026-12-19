import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { BUDGET_CATEGORIES } from "../../../../lib/governance/catalogue"
import { GovernanceError } from "../../../../lib/governance/errors"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import type { GovernanceActor } from "../../../../lib/ops/governance-port"
import { GOVERNANCE_MODULE } from "../../../../modules/governance"
import type GovernanceModuleService from "../../../../modules/governance/service"
import { stepUpPassword } from "../self-confirm"

/**
 * Governance admin API (commerce-operations.md 2.1 and 6). Medusa
 * authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Every route that records a human decision, and the dry
 * run, needs a signed-in admin user that still exists: an API key gets 403.
 */

export const GOVERNANCE_PATH = "/admin/ac/governance"

export const governanceAdminRateLimit = rateLimit({
  name: "governance_admin_ip",
  limit: () => envInt("GOVERNANCE_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/

export const governance = (req: MedusaRequest) =>
  req.scope.resolve<GovernanceModuleService>(GOVERNANCE_MODULE)

const id = z.string().regex(ROUTE_ID)
const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}
/** Store scope from the request: an id, or "global" for store_id null. */
const storeScope = z
  .string()
  .regex(ROUTE_ID)
  .transform((v) => (v === "global" ? null : v))
  .optional()

const isoZoned = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/, "needs a time zone")
  .transform((v) => new Date(v))
  .refine((d) => !Number.isNaN(d.getTime()), "invalid date")

export const approvalsQuery = z.strictObject({
  store_id: storeScope,
  decision: z
    .enum([
      "pending",
      "approved",
      "rejected",
      "revision_requested",
      "cancelled",
      "expired",
    ])
    .optional(),
  action: z.string().max(128).optional(),
  ...page,
})
export const scopeQuery = z.strictObject({ store_id: storeScope })
export const decideBody = z.strictObject({
  decision: z.enum(["approved", "rejected", "revision_requested"]),
  reason_code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  store_id: storeScope,
})
export const cancelBody = z.strictObject({ store_id: storeScope })
/** B168-04b: the requester self-confirms their own approval (step-up). */
export const selfConfirmBody = z.strictObject({
  store_id: storeScope,
  password: stepUpPassword,
})
/** B168-04b: confirm a pending critical change (phrase plus step-up). */
export const confirmChangeBody = z.strictObject({
  store_id: storeScope,
  phrase: z.string().max(64),
  password: stepUpPassword,
})
export const budgetsQuery = z.strictObject({
  category: z.enum(BUDGET_CATEGORIES).optional(),
  mode: z.enum(["real", "simulation"]).optional(),
  store_id: storeScope,
  ...page,
})
export const reservationsQuery = z.strictObject({
  account_id: id.optional(),
  state: z
    .enum(["reserved", "committed", "confirmed", "released", "uncertain"])
    .optional(),
  overrun: z.enum(["true", "false"]).optional(),
  store_id: storeScope,
  ...page,
})
export const resolveBody = z.strictObject({
  state: z.enum(["confirmed", "released"]),
  amount_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  store_id: storeScope,
})
export const autonomyQuery = z.strictObject({
  action: z.string().max(128).optional(),
  store_id: storeScope,
  history: z.enum(["true", "false"]).optional(),
  ...page,
})
export const pausesQuery = z.strictObject({
  active_only: z.enum(["true", "false"]).optional(),
  history: z.enum(["true", "false"]).optional(),
  ...page,
})

/** Audit viewer filters (AG-015-33); store scope is required (contract 12). */
export const auditQuery = z.strictObject({
  store_id: storeScope,
  actor_id: id.optional(),
  actor_type: z.enum(["admin", "system", "agent"]).optional(),
  action: z.string().max(128).optional(),
  // Zone required, so the range does not depend on the server's time zone.
  from: isoZoned.optional(),
  to: isoZoned.optional(),
  limit: page.limit,
  // Merging sources needs offset + limit rows from each, so offset is capped.
  offset: z.coerce.number().int().min(0).max(1000).default(0),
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

/**
 * Contract 12: a by-id route needs a store scope ("global" for store_id
 * null). Without one it answers 400 store_required, so a record of another
 * store is never read or changed (AG-015-08b). Medusa admin has no per-store
 * roles, so the scope cannot be derived from the actor.
 */
export function requireStore(
  scope: { store_id?: string | null },
  res: MedusaResponse
): { store_id: string | null } | undefined {
  if (scope.store_id !== undefined) return { store_id: scope.store_id }
  res.status(400).json({
    code: "store_required",
    message: "store_id is required (an id, or global)",
  })
  return undefined
}

export function notFound(res: MedusaResponse, what: string) {
  res
    .status(404)
    .json({ code: `${what}_not_found`, message: `${what} not found` })
}

/**
 * A signed-in admin user that still exists (a token outlives a deleted
 * user). Anything else, including a secret API key, gets 403.
 */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<GovernanceActor | undefined> {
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

/** Coded errors to their status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof GovernanceError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
