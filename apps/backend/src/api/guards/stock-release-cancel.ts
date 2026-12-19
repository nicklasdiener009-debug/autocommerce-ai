import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  orderLines,
  reconcileReleasedStock,
  restoreReservedFloor,
} from "../../lib/supplier/sync/medusa"

/**
 * B135-08 (IR-W2-132 M1): POST /admin/orders/:id/cancel, inside the order
 * lock and after the paid-cancel guard. Lowers the order's supplier-owned
 * levels BEFORE Medusa releases its reservations (its own reservations are
 * left out of the floor), so the units the AG8-21 clamp kept for the order
 * are never sellable, not even between the release and the order.canceled
 * subscriber. If the cancel then does not happen (Medusa refuses it), the
 * levels are raised back to their reservations, never above, so no unit is
 * sellable that was not before. Best effort: a failure is logged and the
 * subscriber and the sweep job lower afterwards.
 */
export async function preReleaseCancelStock(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const orderId = (req.params as { id?: string } | undefined)?.id
  if (typeof orderId !== "string" || !orderId.startsWith("order_")) {
    return next()
  }
  const container = req.scope as any
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
    warn(m: string): void
  }
  let variantIds: string[] = []
  try {
    const lines = await orderLines(container, orderId)
    variantIds = lines.variantIds
    await reconcileReleasedStock(container, variantIds, {
      releasing: lines.lineItemIds,
    })
  } catch (e) {
    logger.warn(
      formatLog("supplier", "stock_release.pre_cancel_failed", {
        order_id: orderId,
        code: (e as Error)?.name ?? "error",
      })
    )
  }
  if (variantIds.length) {
    // "finish" after a sent answer, "close" if the client went away first.
    let settled = false
    const after = () => {
      if (settled) return
      settled = true
      if (res.statusCode < 400) return
      restoreReservedFloor(container, variantIds).catch((e) =>
        logger.warn(
          formatLog("supplier", "stock_release.restore_failed", {
            order_id: orderId,
            code: (e as Error)?.name ?? "error",
          })
        )
      )
    }
    res.once("finish", after)
    res.once("close", after)
  }
  return next()
}
