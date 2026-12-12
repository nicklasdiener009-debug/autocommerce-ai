import type { MedusaContainer } from "@medusajs/framework/types"
import { containerLaunchDeps } from "../lib/launch/publish/medusa"
import { recoverPublications } from "../lib/launch/publish/recovery"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Publication recovery (product-lifecycle.md section 7.2): every 5 minutes,
 * finishes or undoes publication events left `pending` for more than 5
 * minutes by a stopped process, each under its product lock. It never
 * grants or consumes an approval.
 */
export default async function publicationRecovery(container: MedusaContainer) {
  const deps = containerLaunchDeps(container)
  try {
    const counts = await recoverPublications(deps)
    if (counts.checked) deps.logger.info("publication.recovery", counts)
  } catch (e) {
    // The pending events could not be listed; the next run tries again.
    deps.logger.warn("publication.recovery_failed", {
      error: e instanceof Error ? e.name : "unknown",
    })
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-publication-recovery",
  schedule: "*/5 * * * *",
}
