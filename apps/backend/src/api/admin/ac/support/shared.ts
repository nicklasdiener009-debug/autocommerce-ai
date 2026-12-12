import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  medusaOrderForCart,
  type IdentityDeps,
} from "../../../../lib/support/identity"
import {
  medusaOrderFacts,
  type OrderFactsPort,
} from "../../../../lib/support/tools"
import {
  CASE_STATUSES,
  DRAFT_REJECT_REASONS,
  ESCALATION_REASONS,
  KNOWLEDGE_STATUSES,
  MANUAL_ESCALATION_REASONS,
  SUPPORT_CATEGORIES,
  SUPPORT_CHANNELS,
  SUPPORT_LANGUAGES,
  SUPPORT_PRIORITIES,
} from "../../../../lib/support/types"
import { ORDER_ACCESS_MODULE } from "../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../modules/order-access/service"
import { SUPPORT_MODULE, SupportError } from "../../../../modules/support"
import type SupportModuleService from "../../../../modules/support/service"
import {
  MAX_BODY_CHARS,
  type SupportActor,
} from "../../../../modules/support/service"
import { ROUTE_ID } from "../lifecycle/shared"

/**
 * Support admin API (commerce-operations.md 5.1-5.4). Medusa authenticates
 * every /admin route; the shared limiter applies (middlewares.ts). Every
 * route takes its store scope from the `x-ac-store-id` header and the module
 * filters by it in SQL. Nothing here sends a message, refunds or calls an
 * AI provider.
 */

export const SUPPORT_PATH = "/admin/ac/support"

/** Store scope header (contract 1.6; `store_id` = sales channel id until `store_profile`). */
export const STORE_HEADER = "x-ac-store-id"

export const supportAdminRateLimit = rateLimit({
  name: "support_admin_ip",
  limit: () => envInt("SUPPORT_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const support = (req: MedusaRequest) =>
  req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}
const query = (req: MedusaRequest) =>
  req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query

/** Order facts for drafts (app container; read only). */
export const orderFacts = (req: MedusaRequest): OrderFactsPort =>
  medusaOrderFacts(query(req))

/** Identity through `order_access.resolveAccess` and Medusa's order_cart link. */
export function identityDeps(req: MedusaRequest): IdentityDeps {
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  return {
    resolveAccess: (ref, token) => orderAccess.resolveAccess(ref, token),
    orderForCart: medusaOrderForCart(query(req)),
  }
}

type Auth = { actor_id?: string; actor_type?: string }
const authOf = (req: MedusaRequest): Auth | undefined =>
  (req as MedusaRequest & { auth_context?: Auth }).auth_context

/**
 * Store scope from the header: 400 when missing or malformed, 404 when no
 * such store exists (until `store_profile` is on main, a store is a sales
 * channel, contract 2.3).
 *
 * The header is a data partition, not an authorization boundary: every
 * admin user may choose any store. Per-store admin membership does not exist
 * yet; until it does, isolation guarantees only that one request reads and
 * writes one store's records (contract 2.1).
 */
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

/** Admin user → actor admin; a secret API key → actor system (contract 2.2). */
export function actorOf(req: MedusaRequest): SupportActor {
  const a = authOf(req)
  const id =
    typeof a?.actor_id === "string" && a.actor_id ? a.actor_id : "unknown"
  return a?.actor_type === "user"
    ? { type: "admin", id }
    : { type: "system", id: `api_key:${id}` }
}

/**
 * Decisions (draft approval or rejection, knowledge approval or retirement)
 * need an existing, signed-in admin user. A secret API key gets 403.
 */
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

const id = z.string().regex(ROUTE_ID)
const body = z.string().trim().min(1).max(MAX_BODY_CHARS)
const market = z.string().regex(/^[a-z]{2}$/)
const page = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

export const caseBody = z.strictObject({
  market: market.nullable().optional(),
  language: z.enum(SUPPORT_LANGUAGES),
  channel: z.enum(SUPPORT_CHANNELS),
  body,
  /** Hashed by the service; the address is never stored (5.4 sender check). */
  sender_email: z.string().trim().email().max(320).optional(),
})
export const queueQuery = z.strictObject({
  reason: z.enum(ESCALATION_REASONS).optional(),
  ...page,
})
export const casesQuery = z.strictObject({
  status: z.enum(CASE_STATUSES).optional(),
  category: z.enum(SUPPORT_CATEGORIES).optional(),
  priority: z.enum(SUPPORT_PRIORITIES).optional(),
  ...page,
})
/** Longest analytics window: 366 days. */
export const MAX_ANALYTICS_WINDOW_MS = 366 * 24 * 60 * 60 * 1000
/** Default analytics window when `from` is omitted: 30 days. */
export const DEFAULT_ANALYTICS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const analyticsQuery = z
  .strictObject({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .transform((q, ctx) => {
    const to = q.to ? new Date(q.to) : new Date()
    const from = q.from
      ? new Date(q.from)
      : new Date(to.getTime() - DEFAULT_ANALYTICS_WINDOW_MS)
    const span = to.getTime() - from.getTime()
    if (!(span > 0) || span > MAX_ANALYTICS_WINDOW_MS) {
      ctx.addIssue({
        code: "custom",
        message: "from must be before to, at most 366 days apart",
        path: ["from"],
      })
      return z.NEVER
    }
    return { from, to }
  })
export const noteBody = z.strictObject({ body })
export const manualDraftBody = z.strictObject({
  body,
  dry_run: z.boolean().optional(),
})
export const emptyBody = z.strictObject({})
/** Staff reply send (AG-010-36); no address, no text: both come from stored records. */
export const sendBody = z.strictObject({
  confirm_injection_review: z.boolean().optional(),
  approval_id: z.string().regex(ROUTE_ID).optional(),
})
/** Guest order reference and token (order_access formats); never stored. */
export const identityBody = z.strictObject({
  order_ref: z.string().min(1).max(64),
  token: z.string().min(1).max(256),
})
export const escalateBody = z.strictObject({
  reasons: z
    .array(z.enum(MANUAL_ESCALATION_REASONS))
    .min(1)
    .max(MANUAL_ESCALATION_REASONS.length),
})
export const rejectBody = z.strictObject({
  reason: z.enum(DRAFT_REJECT_REASONS),
})
export const knowledgeBody = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  /** true = the item applies to all stores (store_id null). */
  all_stores: z.boolean().default(false),
  market: market.nullable().optional(),
  language: z.enum(SUPPORT_LANGUAGES),
  body,
  source: z.string().trim().min(1).max(200),
  owner: z.string().trim().min(1).max(200),
  effective_from: z.iso.datetime({ offset: true }),
  review_by: z.iso.datetime({ offset: true }).nullable().optional(),
})
export const knowledgeQuery = z.strictObject({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,63}$/)
    .optional(),
  status: z.enum(KNOWLEDGE_STATUSES).optional(),
  language: z.enum(SUPPORT_LANGUAGES).optional(),
  ...page,
})

/** Path id check: a malformed id answers like an unknown one. */
export function pathId(value: string | undefined): string | undefined {
  return value && id.safeParse(value).success ? value : undefined
}

/** SupportError to its status; anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof SupportError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
