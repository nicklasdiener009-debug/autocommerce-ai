import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  REFUND_HELD_CODE,
  REFUND_HELD_MESSAGE,
  shipmentAfterCancelHold,
} from "../../lib/ops/shipment-after-cancel-hold"
import { orderIdFor } from "./order-money-lock"

/**
 * True for POST /admin/payments/:id/refund as Express routes it: Medusa's
 * router is case-insensitive and ignores one trailing slash (IR-W2-103 H1).
 */
export function isAdminPaymentRefundPath(url: string | undefined): boolean {
  return /^\/admin\/payments\/[^/]+\/refund\/?$/i.test(
    String(url ?? "").split("?")[0]
  )
}

/**
 * IR-W2-131: Medusa's own admin refund route is held like the governed
 * refund flow while a shipment_after_cancel exception is open on the
 * payment's order: 409 refund_held with the exception id. Runs inside the
 * order money lock. A lookup failure fails closed with 503.
 */
export async function refuseHeldPaymentRefund(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (
    req.method !== "POST" ||
    !isAdminPaymentRefundPath(req.originalUrl ?? req.path)
  )
    return next()
  let exception_id: string | null
  try {
    const orderId = await orderIdFor(req, "payment")
    exception_id = orderId
      ? await shipmentAfterCancelHold(req.scope, orderId)
      : null
  } catch {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn(m: string): void
    }
    logger.warn(formatLog("refund-hold", "lookup_failed", {}))
    res.status(503).json({ code: "unavailable", message: "Try again later" })
    return
  }
  if (!exception_id) return next()
  res.status(409).json({
    code: REFUND_HELD_CODE,
    message: REFUND_HELD_MESSAGE,
    exception_id,
  })
}
