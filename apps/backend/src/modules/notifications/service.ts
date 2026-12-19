import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import NotificationDispatch from "./models/notification-dispatch"
import PaymentCheck from "./models/payment-check"

const TABLE = "ac_notification_dispatch"

export type DispatchRow = {
  id: string
  template: string
  subject_id: string
  status: "pending" | "sending" | "retry" | "sent" | "failed" | "skipped"
  attempts: number
  /** When the dispatch was first recorded (the age limit of a paused message). */
  created_at?: Date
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
  PaymentCheck,
}) {
  /** Records the outcome of a detection lookup (insert or update). */
  async recordPaymentCheck(
    paymentSessionId: string,
    outcome: string,
    final: boolean,
    at: Date
  ): Promise<void> {
    const [existing] = await this.listPaymentChecks({ id: paymentSessionId })
    if (existing) {
      await this.updatePaymentChecks({
        id: paymentSessionId,
        outcome,
        final,
        checked_at: at,
        checks: Number(existing.checks ?? 0) + 1,
      })
      return
    }
    try {
      await this.createPaymentChecks({
        id: paymentSessionId,
        outcome,
        final,
        checked_at: at,
        checks: 1,
      })
    } catch (e) {
      if (!isUniqueViolation(e)) {
        throw e
      }
    }
  }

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
   * Records a mail that must not be sent (B140-05b G4: a shipment created
   * with `no_notification`) as a final `skipped` row, so the recovery sweep
   * never sends it. An existing row is left as it is.
   */
  async recordSuppressed(
    template: string,
    subjectId: string,
    reason: string
  ): Promise<void> {
    try {
      await this.createNotificationDispatches({
        template,
        subject_id: subjectId,
        status: "skipped",
        attempts: 0,
        next_attempt_at: null,
        last_error: reason,
      })
    } catch (e) {
      if (!isUniqueViolation(e)) throw e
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
        returning "id", "template", "subject_id", "status", "attempts", "created_at"`,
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
          ...(row.created_at ? { created_at: new Date(row.created_at) } : {}),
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

  /**
   * Outcome writes are conditional on the lease holder: the row must still be
   * `sending` with the attempt number this sender claimed. A stale sender
   * whose lease expired (and whose row another sender took) changes nothing.
   * Returns false when the lease was lost.
   */
  @InjectManager()
  async markSent(
    id: string,
    attempt: number,
    externalId: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    return this.finish_(
      sharedContext,
      id,
      attempt,
      `"status" = 'sent', "sent_at" = now(), "external_id" = ?, "last_error" = null, "next_attempt_at" = null`,
      [externalId]
    )
  }

  @InjectManager()
  async markRetry(
    id: string,
    attempt: number,
    reason: string,
    at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    return this.finish_(
      sharedContext,
      id,
      attempt,
      `"status" = 'retry', "last_error" = ?, "next_attempt_at" = ?`,
      [reason, at]
    )
  }

  /** `retry` at `at` without using up the attempt (a governance pause). */
  @InjectManager()
  async markDeferred(
    id: string,
    attempt: number,
    reason: string,
    at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    return this.finish_(
      sharedContext,
      id,
      attempt,
      `"status" = 'retry', "attempts" = "attempts" - 1, "last_error" = ?, "next_attempt_at" = ?`,
      [reason, at]
    )
  }

  @InjectManager()
  async markFinal(
    id: string,
    attempt: number,
    status: "failed" | "skipped",
    reason: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    return this.finish_(
      sharedContext,
      id,
      attempt,
      `"status" = ?, "last_error" = ?, "next_attempt_at" = null`,
      [status, reason]
    )
  }

  private async finish_(
    sharedContext: Context,
    id: string,
    attempt: number,
    set: string,
    params: unknown[]
  ): Promise<boolean> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "${TABLE}"
          set ${set}, "locked_until" = null, "updated_at" = now()
        where "id" = ? and "status" = 'sending' and "attempts" = ?
          and "deleted_at" is null
        returning "id"`,
      [...params, id, attempt]
    )
    return (rows ?? []).length === 1
  }
}

export default AcNotificationsModuleService
