import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { AC_NOTIFICATIONS_MODULE } from "."
import { isCapturedOrder } from "./container"
import type AcNotificationsModuleService from "./service"
import { ORDER_CONFIRMATION } from "./templates"

/**
 * Order confirmation recovery (B140-05 G2). The dispatch row of the order
 * confirmation is written by the `order.placed` subscriber, after Medusa has
 * committed the order. A crash in between, or a lost event, used to leave no
 * row, so the retry job had nothing to send. This sweep writes the missing row
 * for every paid order in a bounded window; the retry job then sends it. The
 * unique (subject_id, template) row keeps it to one mail per order.
 */

/** Look back this far for paid orders without a confirmation row. */
export const RECOVERY_WINDOW_SECONDS = 48 * 3600
/** Orders younger than this are left to the subscriber. */
export const RECOVERY_GRACE_SECONDS = 5 * 60
/** Orders read per page, and the most pages per run. */
export const RECOVERY_PAGE = 200
export const RECOVERY_MAX_PAGES = 10

export type RecoveryDeps = {
  /** Ids of orders created in [since, until] whose payment was captured. */
  listPaidOrderIds(since: Date, until: Date): Promise<string[]>
  /** Subset of `ids` that already have a row for `template`. */
  existingSubjects(template: string, ids: string[]): Promise<Set<string>>
  ensureDispatch(
    template: string,
    subjectId: string
  ): Promise<{ id: string; created: boolean }>
  logger: { warn(m: string): void; error(m: string): void }
  now?: () => number
}

/** Writes the missing confirmation rows. Returns how many. Never throws. */
export async function recoverMissedConfirmations(
  deps: RecoveryDeps
): Promise<number> {
  const now = (deps.now ?? Date.now)()
  const since = new Date(now - RECOVERY_WINDOW_SECONDS * 1000)
  const until = new Date(now - RECOVERY_GRACE_SECONDS * 1000)
  let created = 0
  try {
    const ids = await deps.listPaidOrderIds(since, until)
    if (!ids.length) return 0
    const have = await deps.existingSubjects(ORDER_CONFIRMATION, ids)
    for (const id of ids) {
      if (have.has(id)) continue
      const r = await deps.ensureDispatch(ORDER_CONFIRMATION, id)
      if (!r.created) continue // the subscriber wrote it meanwhile
      created++
      deps.logger.warn(
        formatLog("notifications", "notification.recovered_missing", {
          template: ORDER_CONFIRMATION,
          subject_id: id,
          dispatch_id: r.id,
        })
      )
    }
  } catch (e) {
    deps.logger.error(
      formatLog("notifications", "notification.recovery_failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
  return created
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

export function recoveryDeps(container: MedusaContainer): RecoveryDeps {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  return {
    async listPaidOrderIds(since, until) {
      const out: string[] = []
      for (let page = 0; page < RECOVERY_MAX_PAGES; page++) {
        const { data } = await query.graph({
          entity: "order",
          fields: [
            "id",
            "payment_collections.status",
            "payment_collections.payments.captured_at",
            "payment_collections.payments.provider_id",
          ],
          filters: { created_at: { $gte: since, $lte: until } },
          pagination: {
            skip: page * RECOVERY_PAGE,
            take: RECOVERY_PAGE,
            order: { created_at: "ASC" },
          },
        })
        for (const o of data)
          if (typeof o?.id === "string" && isCapturedOrder(o)) out.push(o.id)
        if (data.length < RECOVERY_PAGE) break
      }
      return out
    },
    async existingSubjects(template, ids) {
      const rows = await store.listNotificationDispatches(
        { template, subject_id: ids },
        { select: ["subject_id"] }
      )
      return new Set(rows.map((r: { subject_id: string }) => r.subject_id))
    },
    ensureDispatch: (t, s) => store.ensureDispatch(t, s),
    logger: container.resolve(ContainerRegistrationKeys.LOGGER),
  }
}
