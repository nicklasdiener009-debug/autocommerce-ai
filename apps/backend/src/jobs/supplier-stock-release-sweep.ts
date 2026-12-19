import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import {
  reconcileReleasedStock,
  supplierOfferVariantIds,
} from "../lib/supplier/sync/medusa"

export const SWEEP_BATCH = 200

/**
 * B135-08 (IR-W2-132 M2): backstop for released reservations. Lowers every
 * supplier-owned level that is above max(stored supplier target, remaining
 * reservations), so a failed or missed release reconciliation (subscriber
 * error, lost event, a release path without its own hook) cannot leave
 * phantom stock until the supplier sends a newer stock observation. Only
 * lowers; idempotent. A failed batch is logged and the run records a job
 * failure (alerting, AG-015 ac-alerts); the next run retries.
 */
export default async function supplierStockReleaseSweep(
  container: MedusaContainer
) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  let lowered = 0
  let failed = 0
  try {
    const ids = await supplierOfferVariantIds(container)
    for (let i = 0; i < ids.length; i += SWEEP_BATCH) {
      try {
        lowered += (
          await reconcileReleasedStock(container, ids.slice(i, i + SWEEP_BATCH))
        ).length
      } catch (e) {
        failed++
        logger.error(
          formatLog("supplier", "stock_release_sweep.batch_failed", {
            code: (e as Error)?.name ?? "error",
          })
        )
      }
    }
  } catch (e) {
    failed++
    logger.error(
      formatLog("supplier", "stock_release_sweep.failed", {
        code: (e as Error)?.name ?? "error",
      })
    )
  }
  if (lowered)
    logger.info(formatLog("supplier", "stock_release_sweep.run", { lowered }))
  if (failed) await recordJobFailure(container, config.name)
  return { lowered, failed }
}

export const config = {
  name: "ac-supplier-stock-release-sweep",
  schedule: "*/10 * * * *",
}
