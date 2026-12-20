import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import {
  outagePolicyFromEnv,
  runOutageWatch,
  type OutageWatchPorts,
} from "../lib/supplier/outage"
import { medusaLock } from "../lib/supplier/orchestrator/lock"
import {
  pipelineModulesRegistered,
  resolvePorts,
} from "../lib/supplier/orchestrator/wiring"
import { supplierSyncServices } from "../lib/supplier/sync"
import { resolveExceptionPort } from "../workflows/supplier-orders/steps"

/**
 * Real ports: registry for outage state, the stock run lock (IR-W2-207), the
 * stock service for levels.
 */
export function containerOutageWatchPorts(
  container: MedusaContainer
): OutageWatchPorts {
  const registry = resolvePorts(container).registry
  let services: ReturnType<typeof supplierSyncServices> | null = null
  const stock = async () =>
    (
      await (services ??= supplierSyncServices(container, {
        suppliers: { getSupplier: (id) => registry.getSupplier(id) },
      }))
    ).stock
  return {
    listSuppliers: () =>
      registry.listSuppliers({ status: ["active", "failing"] }),
    getSupplier: (id) => registry.getSupplier(id),
    lock: medusaLock(container),
    degradeStock: async (id, policy, guard) =>
      (await stock()).degradeForOutage(id, policy, guard),
  }
}

/**
 * Supplier outage watch (B167-04): every 5 minutes, lowers the stock of
 * suppliers in outage to the degraded level and opens one ops exception per
 * outage after SUPPLIER_OUTAGE_ALERT_MINUTES. Never throws.
 */
export default async function supplierOutageWatch(container: MedusaContainer) {
  if (!pipelineModulesRegistered(container)) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
    error(m: string): void
  }
  try {
    const r = await runOutageWatch(
      containerOutageWatchPorts(container),
      resolveExceptionPort(container),
      outagePolicyFromEnv(),
      new Date()
    )
    if (r.in_outage || r.failed)
      logger.info(formatLog("supplier", "outage_watch.run", r))
  } catch (e) {
    logger.error(
      formatLog("supplier", "outage_watch.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-supplier-outage-watch",
  schedule: "*/5 * * * *",
}
