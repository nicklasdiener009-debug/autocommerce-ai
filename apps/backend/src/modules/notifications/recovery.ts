import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { AC_NOTIFICATIONS_MODULE } from "."
import { isCapturedOrder } from "./container"
import type AcNotificationsModuleService from "./service"
import { ORDER_CONFIRMATION } from "./templates"
import {
  ORDER_CANCELLED,
  ORDER_SHIPPED,
  PRIVACY_COMPLETED,
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_RECEIVED,
  RETURN_REJECTED,
} from "./templates/customer"

/**
 * Customer mail recovery (B140-05 G2, B140-05b G4/G5). Every customer mail's
 * dispatch row is written after the state it reports was committed: by a
 * Medusa event subscriber (order placed, shipment created, order cancelled) or
 * by emitCustomerEvent right after the flow (refund succeeded, return decided
 * or received, privacy request completed). A crash in between, or a lost
 * event, used to leave no row, so the retry job had nothing to send. This
 * sweep reads each source's state for a bounded window and writes the missing
 * rows; the retry job sends them. The unique (subject_id, template) row keeps
 * it to one mail per subject, and `prepare` re-checks the state at send time.
 * A shipment created with `no_notification` gets a `skipped` row from its
 * subscriber, so the sweep leaves it alone.
 */

/** Look back this far for state without its mail row. */
export const RECOVERY_WINDOW_SECONDS = 48 * 3600
/** State younger than this is left to the subscriber or the flow. */
export const RECOVERY_GRACE_SECONDS = 5 * 60
/** Rows read per page, and the most pages per source and run. */
export const RECOVERY_PAGE = 200
export const RECOVERY_MAX_PAGES = 10

/** One kind of state that owes a mail: its template and subject ids. */
export type RecoverySource = {
  template: string
  list(since: Date, until: Date): Promise<string[]>
}

export type RecoveryDeps = {
  sources: RecoverySource[]
  /** Subset of `ids` that already have a row for `template`. */
  existingSubjects(template: string, ids: string[]): Promise<Set<string>>
  ensureDispatch(
    template: string,
    subjectId: string
  ): Promise<{ id: string; created: boolean }>
  logger: { warn(m: string): void; error(m: string): void }
  now?: () => number
}

/**
 * Writes the missing rows, source by source. Returns how many. Never throws:
 * a failing source is logged and the others still run.
 */
export async function recoverMissedMails(deps: RecoveryDeps): Promise<number> {
  const now = (deps.now ?? Date.now)()
  const since = new Date(now - RECOVERY_WINDOW_SECONDS * 1000)
  const until = new Date(now - RECOVERY_GRACE_SECONDS * 1000)
  let created = 0
  for (const src of deps.sources) {
    try {
      const ids = await src.list(since, until)
      if (!ids.length) continue
      const have = await deps.existingSubjects(src.template, ids)
      for (const id of ids) {
        if (have.has(id)) continue
        const r = await deps.ensureDispatch(src.template, id)
        if (!r.created) continue // written meanwhile
        created++
        deps.logger.warn(
          formatLog("notifications", "notification.recovered_missing", {
            template: src.template,
            subject_id: id,
            dispatch_id: r.id,
          })
        )
      }
    } catch (e) {
      deps.logger.error(
        formatLog("notifications", "notification.recovery_failed", {
          template: src.template,
          error: e instanceof Error ? e.name : "unknown",
        })
      )
    }
  }
  return created
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}
type Pg = { raw(sql: string, b?: unknown[]): Promise<{ rows: any[] }> }

async function paged(
  read: (skip: number) => Promise<any[]>,
  keep: (row: any) => string | null
): Promise<string[]> {
  const out: string[] = []
  for (let page = 0; page < RECOVERY_MAX_PAGES; page++) {
    const rows = await read(page * RECOVERY_PAGE)
    for (const r of rows) {
      const id = keep(r)
      if (id) out.push(id)
    }
    if (rows.length < RECOVERY_PAGE) break
  }
  return out
}

const PAID_FIELDS = [
  "payment_collections.status",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.provider_id",
]

/** Orders (Medusa query) with `field` in the window, paid only. */
function orderSource(
  query: Query,
  template: string,
  field: "created_at" | "canceled_at"
): RecoverySource {
  return {
    template,
    list: (since, until) =>
      paged(
        async (skip) =>
          (
            await query.graph({
              entity: "order",
              fields: ["id", ...PAID_FIELDS],
              filters: { [field]: { $gte: since, $lte: until } },
              pagination: {
                skip,
                take: RECOVERY_PAGE,
                order: { [field]: "ASC" },
              },
            })
          ).data,
        (o) => (typeof o?.id === "string" && isCapturedOrder(o) ? o.id : null)
      ),
  }
}

/** Rows of one of our tables with `status` updated in the window. */
function tableSource(
  pg: Pg,
  template: string,
  table: "refund_request" | "return_request" | "privacy_request",
  status: string
): RecoverySource {
  return {
    template,
    list: (since, until) =>
      paged(
        async (skip) =>
          (
            await pg.raw(
              `select "id", "store_id" from "${table}"
                where "status" = ? and "updated_at" >= ? and "updated_at" <= ?
                  and "deleted_at" is null
                order by "updated_at" asc limit ? offset ?`,
              [status, since, until, RECOVERY_PAGE, skip]
            )
          ).rows,
        (r) =>
          typeof r?.id === "string" && typeof r?.store_id === "string"
            ? `${r.store_id}:${r.id}`
            : null
      ),
  }
}

export function recoverySources(query: Query, pg: Pg): RecoverySource[] {
  return [
    orderSource(query, ORDER_CONFIRMATION, "created_at"),
    orderSource(query, ORDER_CANCELLED, "canceled_at"),
    {
      template: ORDER_SHIPPED,
      list: (since, until) =>
        paged(
          async (skip) =>
            (
              await query.graph({
                entity: "fulfillment",
                fields: ["id", "canceled_at"],
                filters: { shipped_at: { $gte: since, $lte: until } },
                pagination: {
                  skip,
                  take: RECOVERY_PAGE,
                  order: { shipped_at: "ASC" },
                },
              })
            ).data,
          (f) => (typeof f?.id === "string" && !f.canceled_at ? f.id : null)
        ),
    },
    tableSource(pg, REFUND_ISSUED, "refund_request", "succeeded"),
    tableSource(pg, RETURN_APPROVED, "return_request", "authorised"),
    tableSource(pg, RETURN_REJECTED, "return_request", "rejected"),
    tableSource(pg, RETURN_RECEIVED, "return_request", "received"),
    tableSource(pg, PRIVACY_COMPLETED, "privacy_request", "completed"),
  ]
}

export function recoveryDeps(container: MedusaContainer): RecoveryDeps {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const pg = container.resolve(
    ContainerRegistrationKeys.PG_CONNECTION
  ) as unknown as Pg
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  return {
    sources: recoverySources(query, pg),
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
