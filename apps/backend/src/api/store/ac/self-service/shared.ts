import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../lib/rate-limit"
import {
  NOT_FOUND,
  issues,
  proofKey,
  proveOrder,
  returnableLines,
  selfServiceIpLimiter,
  selfServiceOrderLimiter,
  type OrderLine,
  type OrderProof,
  type ProvenOrder,
} from "../../../../lib/self-service"
import { ORDER_ACCESS_MODULE } from "../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../modules/order-access/service"
import { keyStore } from "../support/shared"
import { POST_PURCHASE_MODULE } from "../../../../modules/post-purchase"
import type PostPurchaseModuleService from "../../../../modules/post-purchase/service"
import type { z } from "@medusajs/framework/zod"

/**
 * Shared steps of the customer self-service routes (AG-016-01,
 * commerce-operations.md section 15).
 */

export const SELF_SERVICE_PATHS = [
  "/store/ac/self-service/cancel-request",
  "/store/ac/self-service/order-lines",
  "/store/ac/self-service/return-request",
  "/store/ac/self-service/privacy-request",
  "/store/ac/marketing/consent/signup",
  "/store/ac/marketing/consent/confirm",
] as const

export type Logger = {
  info(m: string): void
  warn(m: string): void
  error(m: string): void
}

/**
 * Per-IP limit first (fail closed), then the store of the publishable key.
 * Returns undefined after answering.
 */
export async function begin(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<{ store: string; logger: Logger } | undefined> {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const ip = await checkLimit(selfServiceIpLimiter, clientIpKey(req), logger)
  if (!ip.allowed) {
    sendRateLimited(res, ip.retryAfterSeconds)
    return undefined
  }
  const store = keyStore(req)
  if (!store) {
    res.status(400).json({
      code: "store_scope_required",
      message: "the publishable key must belong to exactly one store",
    })
    return undefined
  }
  return { store, logger }
}

/** Parses the body or answers 400 `invalid_request`. */
export function parseBody<T extends z.ZodTypeAny>(
  schema: T,
  req: MedusaRequest,
  res: MedusaResponse
): z.infer<T> | undefined {
  const parsed = schema.safeParse(req.body ?? {})
  if (!parsed.success) {
    res
      .status(400)
      .json({ code: "invalid_request", message: issues(parsed.error) })
    return undefined
  }
  return parsed.data
}

/**
 * Counts the proof against the per-order limit, then checks it. Unknown
 * order, other store, wrong e-mail and wrong token all answer one 404.
 */
export async function proven(
  req: MedusaRequest,
  res: MedusaResponse,
  store: string,
  logger: Logger,
  proof: OrderProof
): Promise<ProvenOrder | undefined> {
  const limit = await checkLimit(
    selfServiceOrderLimiter,
    proofKey(store, proof.display_id),
    logger
  )
  if (!limit.allowed) {
    sendRateLimited(res, limit.retryAfterSeconds)
    return undefined
  }
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const order = await proveOrder(
    {
      query: req.scope.resolve(ContainerRegistrationKeys.QUERY) as any,
      resolveAccess: (ref, token) => orderAccess.resolveAccess(ref, token),
    },
    store,
    proof
  )
  if (!order) {
    res.status(404).json(NOT_FOUND)
    return undefined
  }
  return order
}

/** A typed module or workflow error ({code, status}) as a JSON answer, else rethrow. */
export function sendKnown(
  res: MedusaResponse,
  e: unknown,
  allowed: readonly string[]
): void {
  const x = e as { code?: unknown; status?: unknown; message?: unknown }
  if (
    typeof x?.code === "string" &&
    typeof x?.status === "number" &&
    allowed.includes(x.code)
  ) {
    res.status(x.status).json({ code: x.code, message: String(x.message) })
    return
  }
  throw e
}

/**
 * The order's lines with the quantity still open for a return (contract 15):
 * ordered minus every return request that is not rejected or cancelled.
 */
export async function loadReturnable(
  req: MedusaRequest,
  store: string,
  order_id: string
) {
  const { data } = await (
    req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
  ).graph({
    entity: "order",
    fields: [
      "id",
      "items.id",
      "items.title",
      "items.variant_title",
      "items.quantity",
    ],
    filters: { id: order_id, sales_channel_id: store },
  })
  const items: OrderLine[] = ((data ?? [])[0]?.items ?? [])
    .map((i: any) => ({
      order_line_id: String(i.id),
      title: String(i.title ?? ""),
      variant_title: i.variant_title ?? null,
      quantity: Number(i.quantity?.numeric ?? i.quantity),
    }))
    .filter((i: OrderLine) => Number.isFinite(i.quantity) && i.quantity > 0)
  const service =
    req.scope.resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
  const returns = await service.listReturns({
    store_id: store,
    order_id,
    limit: 200,
  })
  return { lines: returnableLines(items, returns), returns }
}
