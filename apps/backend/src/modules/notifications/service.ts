import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import NotificationDispatch from "./models/notification-dispatch"

const TABLE = "ac_notification_dispatch"

export type DispatchRow = {
  id: string
  template: string
  subject_id: string
  status: "pending" | "sending" | "retry" | "sent" | "failed" | "skipped"
  attempts: number
}

type Sql = { execute: (sql: string, params?: unknown[]) => Promise<any[]> }

function isUniqueViolation(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? "")
  const code = (e as { code?: string })?.code
  return code === "23505" || /already exists|duplicate key|unique/i.test(msg)
}

/**
 * Dispatch records for guest order emails and operator alerts
 * (docs/architecture/order-notifications.md section 4). The unique
 * (subject_id, template) index is the duplicate guarantee; `claim` is an
 * atomic conditional UPDATE, so two workers (or the subscriber and the retry
 * job) can never send the same row at the same time.
 */
class AcNotificationsModuleService extends MedusaService({
  NotificationDispatch,
}) {
  /**
   * Returns the row for (subject_id, template), creating it on first use.
   * `created` is false for a duplicate event (the row already existed).
   */
  async ensureDispatch(
    template: string,
    subjectId: string
  ): Promise<{ id: string; created: boolean }> {
    const [existing] = await this.listNotificationDispatches({
      template,
      subject_id: subjectId,
    })
    if (existing) {
      return { id: existing.id, created: false }
    }
    try {
      const row = await this.createNotificationDispatches({
        template,
        subject_id: subjectId,
        status: "pending",
        attempts: 0,
        next_attempt_at: new Date(),
      })
      return { id: row.id, created: true }
    } catch (e) {
      if (!isUniqueViolation(e)) {
        throw e
      }
      // A concurrent delivery of the same event created it first.
      const [row] = await this.listNotificationDispatches({
        template,
        subject_id: subjectId,
      })
      if (!row) {
        throw e
      }
      return { id: row.id, created: false }
    }
  }

  /**
   * Atomically takes a due row for sending: pending/retry rows whose
   * next_attempt_at has passed, or sending rows whose lease expired (the
   * previous sender crashed). Returns the row with its new attempt count, or
   * null when another sender holds it or it is not due / already final.
   */
  @InjectManager()
  async claim(
    id: string,
    leaseSeconds: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DispatchRow | null> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "${TABLE}"
          set "status" = 'sending',
              "attempts" = "attempts" + 1,
              "locked_until" = now() + (? * interval '1 second'),
              "updated_at" = now()
        where "id" = ?
          and "deleted_at" is null
          and (
            ("status" in ('pending', 'retry')
              and ("next_attempt_at" is null or "next_attempt_at" <= now()))
            or ("status" = 'sending' and "locked_until" < now())
          )
        returning "id", "template", "subject_id", "status", "attempts"`,
      [leaseSeconds, id]
    )
    const row = rows?.[0]
    return row
      ? {
          id: row.id,
          template: row.template,
          subject_id: row.subject_id,
          status: row.status,
          attempts: Number(row.attempts),
        }
      : null
  }

  /** IDs of rows that are due for an attempt (oldest first). */
  @InjectManager()
  async listDueIds(
    limit: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "id" from "${TABLE}"
        where "deleted_at" is null
          and (
            ("status" in ('pending', 'retry')
              and ("next_attempt_at" is null or "next_attempt_at" <= now()))
            or ("status" = 'sending' and "locked_until" < now())
          )
        order by "next_attempt_at" asc nulls first
        limit ?`,
      [limit]
    )
    return (rows ?? []).map((r) => r.id as string)
  }

  async markSent(id: string, externalId: string | null): Promise<void> {
    await this.updateNotificationDispatches({
      id,
      status: "sent",
      sent_at: new Date(),
      external_id: externalId,
      locked_until: null,
      next_attempt_at: null,
      last_error: null,
    })
  }

  async markRetry(id: string, reason: string, at: Date): Promise<void> {
    await this.updateNotificationDispatches({
      id,
      status: "retry",
      last_error: reason,
      next_attempt_at: at,
      locked_until: null,
    })
  }

  async markFinal(
    id: string,
    status: "failed" | "skipped",
    reason: string
  ): Promise<void> {
    await this.updateNotificationDispatches({
      id,
      status,
      last_error: reason,
      next_attempt_at: null,
      locked_until: null,
    })
  }
}

export default AcNotificationsModuleService
