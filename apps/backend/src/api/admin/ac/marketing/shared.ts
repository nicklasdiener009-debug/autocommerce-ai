import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { SUBJECT_KEY } from "../../../../lib/marketing-ops/consent"
import { EXPERIMENT_METRICS } from "../../../../lib/marketing-ops/optimise"
import {
  CAMPAIGN_CHANNELS,
  PLAN_MARKETS,
  PLAN_OBJECTIVES,
  SUPPRESSION_REASONS,
} from "../../../../lib/marketing-ops/types"
import { CAMPAIGN_STATES } from "../../../../lib/marketing-channels/states"
import {
  MARKETING_OPS_MODULE,
  MarketingOpsError,
} from "../../../../modules/marketing-ops"
import type MarketingOpsModuleService from "../../../../modules/marketing-ops/service"
import {
  MAX_DAILY_MINOR,
  MAX_INT4,
} from "../../../../modules/marketing-ops/rules"
import type { Actor } from "../../../../modules/marketing-ops/rules"
import type { FlowCtx } from "../../../../workflows/marketing-ops/flows"
import { resolveClock } from "../../../../workflows/marketing-ops/sources"

/**
 * Marketing admin API (commerce-operations.md 8.3 DRAFT, brief AG-013-02).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). The store scope comes from the `x-ac-store-id` header
 * (the convention of the support API, AG-010-01) and the module filters by
 * it in SQL. Decisions (approve, reject, activate, budget, resume, admin
 * reconciliation) need a signed-in admin user; API keys get 403. Everything
 * runs on mock adapters: nothing reaches an ad platform or a mailbox.
 */

export const MARKETING_PATH = "/admin/ac/marketing"
export const STORE_HEADER = "x-ac-store-id"
const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/

export const marketingAdminRateLimit = rateLimit({
  name: "marketing_admin_ip",
  limit: () => envInt("MARKETING_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const marketing = (req: MedusaRequest) =>
  req.scope.resolve<MarketingOpsModuleService>(MARKETING_OPS_MODULE)

type Auth = { actor_id?: string; actor_type?: string }
const authOf = (req: MedusaRequest): Auth | undefined =>
  (req as MedusaRequest & { auth_context?: Auth }).auth_context

/** Admin user → actor admin; a secret API key → actor system (contract 2.2). */
export function actorOf(req: MedusaRequest): Actor {
  const a = authOf(req)
  const id =
    typeof a?.actor_id === "string" && a.actor_id ? a.actor_id : "unknown"
  return a?.actor_type === "user"
    ? { type: "admin", id }
    : { type: "system", id: `api_key:${id}` }
}

/** Store scope from the header: 400 when missing or malformed, 404 for an unknown store (sales channel until store_profile). */
export async function storeScope(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const raw = req.get(STORE_HEADER)
  if (typeof raw !== "string" || !ROUTE_ID.test(raw)) {
    res.status(400).json({
      code: "store_scope_required",
      message: `${STORE_HEADER} header is required`,
    })
    return undefined
  }
  const [channel] = await req.scope
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ id: raw }, { take: 1, select: ["id"] })
  if (channel) return raw
  res.status(404).json({ code: "store_not_found", message: "store not found" })
  return undefined
}

/** Decision routes: an existing signed-in admin user, else 403. */
export async function requireUser(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const auth = authOf(req)
  if (
    auth?.actor_type === "user" &&
    typeof auth.actor_id === "string" &&
    ROUTE_ID.test(auth.actor_id)
  ) {
    const [user] = await req.scope
      .resolve(Modules.USER)
      .listUsers({ id: auth.actor_id }, { take: 1 })
    if (user) return user.id
  }
  res
    .status(403)
    .json({ code: "forbidden", message: "this needs a signed-in admin user" })
  return undefined
}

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

export function pathId(
  req: MedusaRequest,
  res: MedusaResponse,
  name = "id"
): string | undefined {
  const v = (req.params as Record<string, string>)[name]
  if (typeof v === "string" && ROUTE_ID.test(v)) return v
  res.status(404).json({ code: "not_found", message: "not found" })
  return undefined
}

/** MarketingOpsError to its status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof MarketingOpsError) {
    const extra = (
      e as MarketingOpsError & {
        authorization?: { decision: string; approval_request_id?: string }
      }
    ).authorization
    res.status(e.status).json({
      code: e.code,
      message: e.message,
      ...(extra?.approval_request_id
        ? { approval_request_id: extra.approval_request_id }
        : {}),
    })
    return
  }
  throw e
}

/**
 * Runs a route body with store scope, optional admin-user check and body
 * schema. `user: true` makes it a decision route (API keys 403).
 */
export async function run<T>(
  req: MedusaRequest,
  res: MedusaResponse,
  opts: { user?: boolean; body?: z.ZodType<T>; status?: number },
  fn: (ctx: FlowCtx, body: T) => Promise<unknown>
) {
  // Actor first (AG-015-27): a decision route answers 403 to an API key or a
  // deleted user before the store scope or the body is read.
  if (opts.user && !(await requireUser(req, res))) return
  const store_id = await storeScope(req, res)
  if (!store_id) return
  let body = undefined as T
  if (opts.body) {
    const parsed = parse(opts.body, req.body, res)
    if (parsed === undefined) return
    body = parsed
  }
  try {
    const out = await fn(
      {
        container: req.scope,
        store_id,
        actor: actorOf(req),
        now: resolveClock(req.scope).now(),
      },
      body
    )
    res.status(opts.status ?? 200).json(out)
  } catch (e) {
    sendError(res, e)
  }
}

// ----- schemas ---------------------------------------------------------------------------

const id = z.string().regex(ROUTE_ID)
const key = z
  .string()
  .min(8)
  .max(200)
  .regex(/^[A-Za-z0-9_:.-]+$/)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const minor = z.number().int().min(0).max(MAX_DAILY_MINOR)
const factValue = z.union([z.string().max(500), z.number().int(), z.boolean()])
export const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

export const planBody = z.strictObject({
  link_id: id,
  market: z.enum(PLAN_MARKETS),
  variant_id: id.nullable().optional(),
  objective: z.enum(PLAN_OBJECTIVES),
  channels: z.array(z.enum(CAMPAIGN_CHANNELS)).min(1).max(4),
  target_cac_minor: minor.nullable().optional(),
  idempotency_key: key,
})
export const plansQuery = z.strictObject({
  status: z.enum(["draft", "approved", "retired"]).optional(),
  product_id: id.optional(),
  ...page,
})
export const creativeBody = z.strictObject({
  plan_id: id,
  channel: z.enum(CAMPAIGN_CHANNELS),
  locale: z.enum(["nl-NL", "de-DE", "en-GB"]),
  headline: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(2000),
  claims: z
    .array(
      z.strictObject({
        key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        value: factValue,
      })
    )
    .max(20)
    .default([]),
  origin: z.enum(["human", "ai_suggested"]).default("human"),
})
export const campaignBody = z.strictObject({
  plan_id: id,
  channel: z.enum(CAMPAIGN_CHANNELS),
  name: z.string().trim().min(1).max(200),
  daily_minor: minor,
  currency: z.string().regex(/^[a-z]{3}$/),
  start_day: day,
  end_day: day,
  creative_ids: z.array(id).min(1).max(10),
  idempotency_key: key,
})
export const campaignsQuery = z.strictObject({
  status: z.enum(CAMPAIGN_STATES).optional(),
  plan_id: id.optional(),
  ...page,
})
export const emptyBody = z.strictObject({})
export const approvalBody = z.strictObject({ approval_id: id.optional() })
export const budgetBody = z.strictObject({
  daily_minor: minor,
  approval_id: id.optional(),
})
export const audienceBody = z.strictObject({
  subject_keys: z.array(z.string().regex(SUBJECT_KEY)).min(1).max(10_000),
})
export const adminReconcileBody = z.strictObject({
  state: z.enum(["active", "failed"]),
  evidence_ref: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_:./-]+$/),
  external_campaign_ref: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_:.-]+$/)
    .optional(),
})
export const claimBody = z.strictObject({
  order_id: id,
  value_minor: z.number().int().min(0).max(MAX_INT4),
})
export const experimentBody = z.strictObject({
  hypothesis_code: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  metric: z.enum(EXPERIMENT_METRICS),
  arms: z
    .array(z.strictObject({ creative_id: id, split_bp: z.number().int() }))
    .min(2)
    .max(4),
  max_days: z.number().int(),
  min_orders_per_arm: z.number().int().optional(),
})
export const attributionQuery = z.strictObject({ plan_id: id.optional() })
/** The address is turned into a store-scoped key at once and never stored or echoed. */
export const signupBody = z.strictObject({
  address: z.string().min(3).max(320),
  source: z.string().min(1).max(40),
  evidence_ref: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_:.-]+$/),
})
export const confirmBody = z.strictObject({
  subject_key: z.string().regex(SUBJECT_KEY),
  token: z.string().min(16).max(200),
})
const subjectOrAddress = {
  subject_key: z.string().regex(SUBJECT_KEY).optional(),
  address: z.string().min(3).max(320).optional(),
}
export const unsubscribeBody = z
  .strictObject({
    ...subjectOrAddress,
    source: z.enum(["unsubscribe_link", "admin_withdrawal"]),
  })
  .refine((b) => !!b.subject_key !== !!b.address, "give subject_key or address")
export const suppressBody = z
  .strictObject({ ...subjectOrAddress, reason: z.enum(SUPPRESSION_REASONS) })
  .refine((b) => !!b.subject_key !== !!b.address, "give subject_key or address")
export const consentStatusBody = z.strictObject({
  subject_keys: z.array(z.string().regex(SUBJECT_KEY)).min(1).max(1000),
})
