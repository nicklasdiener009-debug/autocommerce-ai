import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  REFUND_STATUSES,
  RETURN_STATUSES,
} from "../../../../lib/order-ops/states"
import { PostPurchaseError } from "../../../../lib/post-purchase/errors"
import { REFUND_REASON_CODES } from "../../../../lib/post-purchase/refunds"
import { RETURN_REASON_CODES } from "../../../../lib/post-purchase/returns"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { POST_PURCHASE_MODULE } from "../../../../modules/post-purchase"
import type PostPurchaseModuleService from "../../../../modules/post-purchase/service"
import { ROUTE_ID } from "../lifecycle/shared"

export { requireUser } from "../finance/shared"
export { ROUTE_ID }

/**
 * Post-purchase admin API (commerce-operations.md 4.8; brief AG-009-03):
 * risk assessments, returns and refund requests. Medusa authenticates every
 * /admin route; the shared limiter applies (middlewares.ts). Every read and
 * write is scoped by the `store_id` the request names; a record of another
 * store answers 404. Every POST records a person's decision and needs a
 * signed-in admin user (API keys get 403).
 */
export const POST_PURCHASE_PATH = "/admin/ac/post-purchase"

export const postPurchaseAdminRateLimit = rateLimit({
  name: "post_purchase_admin_ip",
  limit: () => envInt("POST_PURCHASE_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const postPurchaseService = (req: MedusaRequest) =>
  req.scope.resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)

const id = z.string().regex(ROUTE_ID)
const key = z.string().regex(/^[A-Za-z0-9_:.-]{8,128}$/)
const code = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
const ref = z.string().regex(/^[A-Za-z0-9_:.\/-]{1,200}$/)
const page = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}

export const storeQuery = z.strictObject({ store_id: id })

export const refundListQuery = z.strictObject({
  store_id: id,
  order_id: id.optional(),
  status: z.enum(REFUND_STATUSES).optional(),
  ...page,
})

export const refundCreateBody = z.strictObject({
  store_id: id,
  order_id: id,
  amount_minor: z
    .number()
    .int()
    .positive()
    .refine(Number.isSafeInteger, "must be a safe integer"),
  currency: z.string().regex(/^[a-z]{3}$/),
  reason_code: z.enum(REFUND_REASON_CODES),
  return_request_id: id.optional(),
  idempotency_key: key,
})

export const REFUND_ACTIONS = [
  "execute",
  "reconcile",
  "cancel",
  "retry",
] as const
export type RefundAction = (typeof REFUND_ACTIONS)[number]

export const refundActionBody = z.strictObject({
  store_id: id,
  approval_id: id.optional(),
  reason_code: code.optional(),
})

export const returnListQuery = z.strictObject({
  store_id: id,
  order_id: id.optional(),
  status: z.enum(RETURN_STATUSES).optional(),
  ...page,
})

export const returnCreateBody = z.strictObject({
  store_id: id,
  order_id: id,
  lines: z
    .array(
      z.strictObject({
        order_line_id: id,
        quantity: z.number().int().min(1).max(1000),
      })
    )
    .min(1)
    .max(100),
  reason_code: z.enum(RETURN_REASON_CODES),
  idempotency_key: key,
})

export const returnDecideBody = z.strictObject({
  store_id: id,
  decision: z.enum(["authorise", "reject", "escalate"]),
  reason_code: code,
  approval_id: id.optional(),
})

export const returnTransitionBody = z.strictObject({
  store_id: id,
  to: z.enum(["in_transit", "received", "closed", "cancelled"]),
  reason_code: code,
  supplier_return_ref: ref.optional(),
  evidence_ref: ref.optional(),
})

export const riskListQuery = z.strictObject({
  store_id: id,
  order_id: id.optional(),
  ...page,
})

export const riskAssessBody = z.strictObject({ store_id: id, order_id: id })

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
 * Parses the request and checks that its `store_id` names an existing store
 * (contract 12: wave 2 routes check the store; until `store_profile` is on
 * main a store is a sales channel, contract 2.3): 404 `store_not_found`.
 */
export async function parseScoped<T extends { store_id: string }>(
  schema: z.ZodType<T>,
  value: unknown,
  req: MedusaRequest,
  res: MedusaResponse
): Promise<T | undefined> {
  const v = parse(schema, value, res)
  if (!v) return undefined
  const [channel] = await req.scope
    .resolve(Modules.SALES_CHANNEL)
    .listSalesChannels({ id: v.store_id }, { take: 1, select: ["id"] })
  if (channel) return v
  res.status(404).json({ code: "store_not_found", message: "store not found" })
  return undefined
}

export function routeId(
  req: MedusaRequest,
  res: MedusaResponse,
  name: string,
  what: string
): string | undefined {
  const v = req.params?.[name] ?? ""
  if (ROUTE_ID.test(v)) return v
  res.status(404).json({ code: "not_found", message: `${what} not found` })
  return undefined
}

// 503: retryable read failure (supplier_orders_unreadable, IR-W2-219 M1).
const STATUSES = new Set([400, 403, 404, 409, 503])
/** Detail keys a refusal may carry to the client (no personal data). */
const DETAIL_KEYS = [
  "reasons",
  "approval_request_id",
  "capacity_minor",
  "refund",
  "attempt",
  // B119-08: refund_exceeds_return / quantity_exceeds_returnable
  "lines_minor",
  "shipping_minor",
  "max_minor",
  "order_line_id",
  "returnable",
]

/**
 * Coded errors to `{code, message}` plus safe details. Errors that crossed a
 * workflow boundary may lose their class, so a plain object with a known
 * status and a snake_case code is mapped too; anything else is Medusa's 500.
 */
export function sendError(res: MedusaResponse, e: unknown) {
  const x = e as {
    code?: unknown
    status?: unknown
    message?: unknown
    details?: Record<string, unknown>
  } | null
  if (
    e instanceof PostPurchaseError ||
    (x &&
      typeof x.code === "string" &&
      /^[a-z][a-z0-9_]{1,63}$/.test(x.code) &&
      STATUSES.has(Number(x.status)))
  ) {
    const body: Record<string, unknown> = {
      code: x!.code,
      message: String(x!.message ?? ""),
    }
    for (const k of DETAIL_KEYS) {
      if (x!.details && x!.details[k] !== undefined) body[k] = x!.details[k]
    }
    res.status(Number(x!.status)).json(body)
    return
  }
  throw e
}
