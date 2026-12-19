import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../lib/rate-limit"
import { formatLog } from "../../../../lib/log"
import type { Limiter } from "../../../../lib/rate-limit"
import {
  NOT_FOUND,
  emailLimitKey,
  issues,
  proofKey,
  proveOrder,
  selfServiceIpLimiter,
  selfServiceOrderLimiter,
  selfServiceProofEmailLimiter,
  selfServiceStoreProofLimiter,
  tokenOrder,
  type OrderLine,
  type OrderProof,
  type ProvenOrder,
} from "../../../../lib/self-service"
import { ORDER_ACCESS_MODULE } from "../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../modules/order-access/service"
import { POST_PURCHASE_MODULE } from "../../../../modules/post-purchase"
import type PostPurchaseModuleService from "../../../../modules/post-purchase/service"
import { keyStore } from "../support/shared"
import type { z } from "@medusajs/framework/zod"

/**
 * Shared steps of the customer self-service routes (AG-016-01,
 * commerce-operations.md section 15).
 */

export const SELF_SERVICE_PATHS = [
  "/store/ac/self-service/cancel-request",
  "/store/ac/self-service/order-lines",
  "/store/ac/self-service/return-request",
  "/store/ac/self-service/withdrawal-request",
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
 * Order proof with its limits (commerce-operations.md 15). It resolves a
 * given reference and token first (both lookups always run). Only a proof
 * without a valid token counts against the store's proof budget, the address
 * and the display id, so nobody can lock a customer who holds the token out
 * (IR-W2-54 L4, SEC-0915-70/71). Unknown order, other
 * store, wrong e-mail and wrong token all answer one 404.
 */
export async function proven(
  req: MedusaRequest,
  res: MedusaResponse,
  store: string,
  logger: Logger,
  proof: OrderProof
): Promise<ProvenOrder | undefined> {
  const refused = async (limiter: Limiter, id: string) => {
    const d = await checkLimit(limiter, id, logger)
    if (d.allowed) return false
    if (limiter === selfServiceStoreProofLimiter)
      logger.warn(
        formatLog("self-service", "proof.store_budget_exhausted", {
          store_id: store,
        })
      )
    sendRateLimited(res, d.retryAfterSeconds)
    return true
  }
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const deps = {
    query: req.scope.resolve(ContainerRegistrationKeys.QUERY) as any,
    resolveAccess: (ref: unknown, token: unknown) =>
      orderAccess.resolveAccess(ref, token),
  }
  const viaToken = await tokenOrder(deps, proof, store)
  // SEC-0915-70/71: a valid token is a secret nobody can guess, so it is
  // exempt from every proof limit; otherwise anyone could lock all of a
  // store's customers (store budget) or one known customer (address limit)
  // out of their own orders. Proofs without a valid token count as before.
  if (!viaToken) {
    if (await refused(selfServiceStoreProofLimiter, store)) return undefined
    if (
      await refused(
        selfServiceProofEmailLimiter,
        `${store}:${emailLimitKey(proof.email)}`
      )
    )
      return undefined
    if (
      await refused(selfServiceOrderLimiter, proofKey(store, proof.display_id))
    )
      return undefined
  }
  const order = await proveOrder(deps, store, proof, viaToken)
  // IR-W2-87 Low-2: a valid token skips the shared limits above, so a wrong
  // e-mail with it is counted on its own key. Only a holder of this token
  // can spend it, so nobody else can lock the owner out.
  if (
    !order &&
    viaToken &&
    (await refused(
      selfServiceOrderLimiter,
      `${proofKey(store, proof.display_id)}:tok`
    ))
  )
    return undefined
  if (!order) {
    res.status(404).json(NOT_FOUND)
    return undefined
  }
  return order
}

type Resolver = { resolve: <T = unknown>(key: string) => T }

/**
 * The order's lines (with titles) in `store` and its return requests: the
 * inputs of `planReturn` and `returnableLines`. A return request must call
 * this inside the order's money lock, so the open quantity it checks is the
 * one its insert sees (IR-W2-54 M2, IR-W2-70).
 */
export async function readReturnState(
  scope: Resolver,
  store: string,
  order_id: string
): Promise<{
  items: OrderLine[]
  returns: Awaited<ReturnType<PostPurchaseModuleService["listReturns"]>>
}> {
  const query = scope.resolve<{
    graph: (q: Record<string, unknown>) => Promise<{ data: any[] }>
  }>(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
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
      order_line_id: String(i?.id),
      title: String(i?.title ?? ""),
      variant_title:
        typeof i?.variant_title === "string" ? i.variant_title : null,
      quantity: Number(i?.quantity?.numeric ?? i?.quantity),
    }))
    .filter((i: OrderLine) => Number.isFinite(i.quantity) && i.quantity > 0)
  const returns = await scope
    .resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
    .listReturns({ store_id: store, order_id, limit: 200 })
  return { items, returns }
}
