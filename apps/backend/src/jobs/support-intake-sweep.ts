import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SUPPORT_MODULE } from "../modules/support"
import type SupportModuleService from "../modules/support/service"

/** A case still `new` after this long was missed by intake classification. */
export const STALE_NEW_MS = 5 * 60 * 1000
export const SWEEP_BATCH = 100

/**
 * Support intake sweep: escalates (manual_review) cases left in `new` when
 * both classification and the intake fallback failed. Off unless
 * SUPPORT_INTAKE_SWEEP=on.
 */
export default async function supportIntakeSweep(container: MedusaContainer) {
  if (process.env.SUPPORT_INTAKE_SWEEP !== "on") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const n = await container
      .resolve<SupportModuleService>(SUPPORT_MODULE)
      .escalateStaleNewCases(STALE_NEW_MS, SWEEP_BATCH, {
        type: "system",
        id: "support_intake_sweep",
      })
    if (n) logger.info(`support.intake_sweep escalated=${n}`)
  } catch (e) {
    logger.warn(
      `support.intake_sweep_failed error=${e instanceof Error ? e.name : "unknown"}`
    )
  }
}

export const config = {
  name: "ac-support-intake-sweep",
  schedule: "*/5 * * * *",
}
