import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { LIFECYCLE_MODULE } from "../modules/lifecycle"
import {
  runBackfill,
  type BackfillLink,
  type BackfillPorts,
} from "../modules/lifecycle/backfill"
import type LifecycleModuleService from "../modules/lifecycle/service"
import { SUPPLIER_CATALOGUE_MODULE } from "../modules/supplier-catalogue"
import { SUPPLIER_SYNC_MODULE } from "../modules/supplier-sync"

/**
 * Lifecycle back-fill CLI (product-lifecycle.md section 5.1):
 *
 *   pnpm --filter @autocommerce/backend lifecycle:backfill
 *
 * Writes lifecycle states 1-2 (actor `system`) for existing supplier product
 * links. Idempotent: a second run writes nothing. Prints counts only.
 */

type Listing = {
  listSupplierProductLinks(
    filter: Record<string, unknown>,
    config: Record<string, unknown>
  ): Promise<BackfillLink[]>
}
type Runs = {
  listSupplierSyncRuns(
    filter: Record<string, unknown>,
    config: Record<string, unknown>
  ): Promise<{ id: string }[]>
}

export function containerPorts(
  container: ExecArgs["container"]
): BackfillPorts {
  const links = container.resolve<Listing>(SUPPLIER_CATALOGUE_MODULE)
  const runs = container.resolve<Runs>(SUPPLIER_SYNC_MODULE)
  const lifecycle = container.resolve<LifecycleModuleService>(LIFECYCLE_MODULE)
  return {
    links: (afterId, limit) =>
      links.listSupplierProductLinks(afterId ? { id: { $gt: afterId } } : {}, {
        select: [
          "id",
          "product_id",
          "content_hash",
          "last_run_id",
          "last_result",
          "quarantine",
        ],
        order: { id: "ASC" },
        take: limit,
      }),
    existingRuns: async (ids) =>
      new Set(
        (
          await runs.listSupplierSyncRuns(
            { id: ids },
            { select: ["id"], take: null }
          )
        ).map((r) => r.id)
      ),
    currentStates: (ids) => lifecycle.currentStates(ids),
    recordTransition: (t) => lifecycle.recordTransition(t),
  }
}

export default async function lifecycleBackfillScript({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const report = await runBackfill(containerPorts(container))
  logger.info(`lifecycle:backfill ${JSON.stringify(report)}`)
}
