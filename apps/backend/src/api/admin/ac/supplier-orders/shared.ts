import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import {
  SHIPMENT_STATUSES,
  SUPPLIER_ORDER_STATUSES,
} from "../../../../lib/order-ops/states"
import { SupplierOrderModuleError } from "../../../../modules/supplier-order/errors"
import type { Actor } from "../../../../modules/supplier-order/service"
import { PostPurchaseError } from "../../../../lib/post-purchase/errors"
import { SupplierOrderFlowError } from "../../../../workflows/supplier-orders/flows"

/**
 * Supplier order admin API (commerce-operations.md 4.4, 4.5 and 2.1).
 * Medusa authenticates every /admin route; the shared limiter applies
 * (middlewares.ts). Store scope: every call names its `store_id` and the
 * module filters by it in SQL, so another store's ids answer 404. Routes
 * that decide or act (create, submit, reconcile, reset, sync, shipments)
 * need a signed-in admin user; a secret API key gets 403.
 */
export const SUPPLIER_ORDERS_PATH = "/admin/ac/supplier-orders"

export const supplierOrdersAdminRateLimit = rateLimit({
  name: "supplier_orders_admin_ip",
  limit: () => envInt("SUPPLIER_ORDERS_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

export const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/
const id = z.string().regex(ROUTE_ID)
const isoDate = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date")

export const storeQuery = z.strictObject({ store_id: id })
export const listQuery = z.strictObject({
  store_id: id,
  order_id: id.optional(),
  supplier_id: id.optional(),
  status: z.enum(SUPPLIER_ORDER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
})
export const createBody = z.strictObject({ store_id: id, order_id: id })
export const storeBody = z.strictObject({ store_id: id })
export const cancelBody = z.strictObject({
  store_id: id,
  reason_code: z
    .string()
    .regex(/^[a-z0-9_.-]{1,64}$/)
    .optional(),
})
export const submitBody = z.strictObject({
  store_id: id,
  approval_id: id.optional(),
})
export const shipmentBody = z.strictObject({
  store_id: id,
  /** Client key that makes a repeated admin entry return the first parcel. */
  idempotency_key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  carrier_code: z
    .string()
    .regex(/^[a-z0-9_.-]{1,64}$/)
    .optional(),
  tracking_number: z
    .string()
    .regex(/^[A-Za-z0-9-]{4,64}$/)
    .optional(),
  tracking_url: z.string().max(2048).optional(),
  status: z.enum(SHIPMENT_STATUSES).default("pending"),
  observed_at: isoDate.optional(),
  estimated_delivery: isoDate.optional(),
  items: z
    .array(
      z.strictObject({
        supplier_order_item_id: id,
        quantity: z.number().int().min(1).max(1000),
      })
    )
    .min(1)
    .max(200),
})
export const shipmentStatusBody = z.strictObject({
  store_id: id,
  status: z.enum(SHIPMENT_STATUSES),
  observed_at: isoDate.optional(),
  raw_code: z
    .string()
    .regex(/^[a-z0-9_.-]{1,64}$/)
    .optional(),
  estimated_delivery: isoDate.optional(),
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

/** Coded errors to their status and `{code, message}` (plus details); anything else to Medusa's 500. */
export function sendError(res: MedusaResponse, e: unknown) {
  if (e instanceof SupplierOrderFlowError) {
    res
      .status(e.status)
      .json({ code: e.code, message: e.message, ...e.details })
    return
  }
  if (e instanceof PostPurchaseError) {
    // The post-purchase gate (supplier_submission_blocked, order_not_found).
    res
      .status(e.status)
      .json({ code: e.code, message: e.message, ...e.details })
    return
  }
  if (e instanceof SupplierOrderModuleError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  if ((e as { code?: string })?.code === "invalid_routing_input") {
    // The order or supplier data could not form a valid routing input: not the caller's fault.
    res.status(409).json({
      code: "routing_input_invalid",
      message: "order or supplier data is not routable",
    })
    return
  }
  throw e
}
