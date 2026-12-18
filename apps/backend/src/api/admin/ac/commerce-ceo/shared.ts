import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { CommerceCeoError } from "../../../../lib/commerce-ceo/errors"
import {
  CYCLE_LIMITS,
  CYCLE_STATUSES,
  DECISION_EXECUTION_STATUSES,
  DECISION_REF,
  OBJECTIVE_KEY,
  PROPOSAL_STATUSES,
  REPORT_KINDS,
} from "../../../../lib/commerce-ceo/types"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import type { GovernanceActor } from "../../../../lib/ops/governance-port"
import { COMMERCE_CEO_MODULE } from "../../../../modules/commerce-ceo"
import type CommerceCeoModuleService from "../../../../modules/commerce-ceo/service"
import { storeExists } from "../../../../workflows/commerce-ceo/sources"

/**
 * Runtime commerce CEO admin API (commerce-operations.md 2.1, 6.7, 6.8).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Store scope comes from the required `store_id` query
 * parameter and every query filters by it. Writes (objectives, cycles,
 * reports, proposal decisions) need a signed-in admin user that still
 * exists: an API key gets 403.
 */
export const COMMERCE_CEO_PATH = "/admin/ac/commerce-ceo"

export const commerceCeoAdminRateLimit = rateLimit({
  name: "commerce_ceo_admin_ip",
  limit: () => envInt("COMMERCE_CEO_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/

export const ceo = (req: MedusaRequest) =>
  req.scope.resolve<CommerceCeoModuleService>(COMMERCE_CEO_MODULE)

const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}
const store_id = z.string().regex(ROUTE_ID)
const isoDate = z.iso.datetime({ offset: true }).transform((v) => new Date(v))

export const storeQuery = z.strictObject({ store_id })
export const objectivesQuery = z.strictObject({
  store_id,
  key: z.string().regex(OBJECTIVE_KEY).optional(),
  history: z.enum(["true", "false"]).optional(),
})
export const decisionsQuery = z.strictObject({
  store_id,
  agent_id: z.string().regex(ROUTE_ID).optional(),
  cycle_id: z.string().regex(ROUTE_ID).optional(),
  execution_status: z.enum(DECISION_EXECUTION_STATUSES).optional(),
  ...page,
})
export const cyclesQuery = z.strictObject({
  store_id,
  status: z.enum(CYCLE_STATUSES).optional(),
  ...page,
})
export const cycleBody = z.strictObject({
  idempotency_key: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{8,120}$/)
    .optional(),
  max_steps: z.number().int().min(1).max(CYCLE_LIMITS.max_max_steps).optional(),
  max_runtime_ms: z
    .number()
    .int()
    .min(CYCLE_LIMITS.min_max_runtime_ms)
    .max(CYCLE_LIMITS.max_max_runtime_ms)
    .optional(),
})
export const learningQuery = z.strictObject({
  store_id,
  proposal_status: z.enum(PROPOSAL_STATUSES).optional(),
  ...page,
})
export const proposalBody = z.strictObject({
  decision: z.enum(["accepted", "rejected"]),
  decision_ref: z.string().regex(DECISION_REF).optional(),
})
export const reportsQuery = z.strictObject({
  store_id,
  kind: z.enum(REPORT_KINDS).optional(),
  ...page,
})
export const reportBody = z.strictObject({
  kind: z.enum(REPORT_KINDS),
  at: isoDate.optional(),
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
 * Parses the query and checks that its `store_id` names an existing store
 * (contract 12): unknown stores answer 404 `store_not_found`.
 */
export async function scoped<T extends { store_id: string }>(
  req: MedusaRequest,
  res: MedusaResponse,
  schema: z.ZodType<T>
): Promise<T | undefined> {
  const q = parse(schema, req.query, res)
  if (!q) return undefined
  if (!(await storeExists(req.scope, q.store_id))) {
    res
      .status(404)
      .json({ code: "store_not_found", message: "store not found" })
    return undefined
  }
  return q
}

/** A signed-in admin user that still exists; anything else (an API key) gets 403. */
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
  if (e instanceof CommerceCeoError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
