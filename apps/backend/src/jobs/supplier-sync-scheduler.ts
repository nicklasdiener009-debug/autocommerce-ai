import type { MedusaContainer } from "@medusajs/framework/types"
import { containerDeps } from "../lib/supplier/orchestrator/run"
import { schedulerTick } from "../lib/supplier/orchestrator/schedule"
import { PipelineNotWiredError } from "../lib/supplier/orchestrator/ports"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Supplier sync scheduler (supplier-pipeline.md section 11): every 5 minutes,
 * marks abandoned runs, then starts at most 2 due runs of active or failing
 * suppliers with backoff. Runs in the worker process; per-run locks keep
 * overlapping ticks safe.
 */
export default async function supplierSyncScheduler(
  container: MedusaContainer
) {
  const deps = containerDeps(container)
  try {
    const r = await schedulerTick(deps)
    if (r.abandoned || r.started.length) {
      deps.logger.info("supplier_sync.tick", {
        abandoned: r.abandoned,
        started: r.started.length,
      })
    }
  } catch (e) {
    // Not wired yet (no registry): nothing to schedule, stay quiet.
    if (e instanceof PipelineNotWiredError) return
    deps.logger.warn("supplier_sync.tick_failed", {
      error: e instanceof Error ? e.name : "unknown",
    })
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-supplier-sync-scheduler",
  schedule: "*/5 * * * *",
}
