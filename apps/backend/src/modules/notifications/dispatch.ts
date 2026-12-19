import { formatLog } from "../../lib/log"
import type { DispatchRow } from "./service"

/**
 * Notification dispatch (docs/architecture/order-notifications.md section 4).
 * Pure logic with injected dependencies so it can be unit tested; the Medusa
 * wiring lives in container.ts. Rules:
 * - one record per (subject_id, template): a duplicate event never sends twice;
 * - content and recipient are read from verified Medusa state at send time;
 * - a send failure is retried with backoff by the worker job and never
 *   throws into the caller, so the order is never affected;
 * - logs carry identifiers and reason codes only.
 */

/** Seconds to wait after attempt n (1-based) before the next one. */
export const BACKOFF_SECONDS = [30, 120, 600, 1800, 7200]
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length + 1
/** A sender that crashes mid-send releases the row after this lease. */
export const LEASE_SECONDS = 120
/** Codes that will not get better by retrying. */
const PERMANENT = new Set(["smtp_5xx", "unknown_template", "invalid_recipient"])

/**
 * A customer message: the governance action and the order's sales channel,
 * so a pause can stop it (commerce-operations.md 6.5, AG-015-09).
 */
export type PauseSubject = {
  action: string
  sales_channel_id: string | null
}

export type Prepared =
  | {
      kind: "ready"
      to: string
      data: Record<string, unknown>
      /** Set for messages to customers; operator alerts carry none. */
      pause?: PauseSubject
    }
  | { kind: "not_ready"; reason: string }
  | { kind: "skip"; reason: string }

export type DispatchStore = {
  ensureDispatch(
    template: string,
    subjectId: string
  ): Promise<{ id: string; created: boolean }>
  claim(id: string, leaseSeconds: number): Promise<DispatchRow | null>
  listDueIds(limit: number): Promise<string[]>
  /** Each mark* returns false when this sender no longer holds the lease. */
  markSent(
    id: string,
    attempt: number,
    externalId: string | null
  ): Promise<boolean>
  markRetry(
    id: string,
    attempt: number,
    reason: string,
    at: Date
  ): Promise<boolean>
  markFinal(
    id: string,
    attempt: number,
    status: "failed" | "skipped",
    reason: string
  ): Promise<boolean>
  /**
   * Puts the row back to `retry` at `at` and gives the claimed attempt back,
   * so a pause never uses up the retry budget. False when the lease was lost.
   */
  markDeferred(
    id: string,
    attempt: number,
    reason: string,
    at: Date
  ): Promise<boolean>
}

/** A paused message is looked at again after this many seconds. */
export const PAUSE_DEFER_SECONDS = 60
/**
 * A message still paused this long after it was recorded is dropped instead
 * of sent late, and an operational exception is opened (IR-W2-55 L2).
 */
export const PAUSE_MAX_AGE_SECONDS = 72 * 3600

export type DispatchDeps = {
  store: DispatchStore
  prepare(template: string, subjectId: string): Promise<Prepared>
  send(input: {
    to: string
    template: string
    data: Record<string, unknown>
    idempotency_key: string
  }): Promise<{ external_id: string | null }>
  /**
   * True while a governance pause stops this message. Required for any
   * prepared message that carries `pause`; missing or throwing counts as
   * paused (fail closed).
   */
  isPaused?(subject: PauseSubject): Promise<boolean>
  /**
   * True when the recipient hard-bounced in the message's store: customer mail
   * is then not sent (B115-01). Transactional mail is otherwise still sent to
   * suppressed addresses. Missing or throwing: the message is sent (a lookup
   * failure never loses an order mail).
   */
  isHardBounced?(to: string, subject: PauseSubject): Promise<boolean>
  /**
   * Opens the operational exception for customer mail skipped because the
   * recipient hard-bounced (the customer got no confirmation, an operator
   * must reach them). Missing or throwing: the row is not skipped, it is
   * retried and finally failed, so the drop is never silent (IR-W2-102 M1).
   */
  onHardBounced?(row: DispatchRow, subject: PauseSubject): Promise<void>
  /**
   * Opens the operational exception for a message dropped after
   * PAUSE_MAX_AGE_SECONDS. Missing or throwing: the message keeps waiting,
   * it is never dropped silently.
   */
  onPauseExpired?(row: DispatchRow, subject: PauseSubject): Promise<void>
  /**
   * Called once after a row ends `failed` (permanent error or retries used
   * up), so the owner sees a visible exception. Best effort: a throw is
   * logged and never changes the outcome or reaches the caller.
   */
  onFailed?(row: DispatchRow, reason: string): Promise<void>
  logger: {
    info(m: string): void
    warn(m: string): void
    error(m: string): void
  }
  now?: () => number
}

export type AttemptResult =
  "sent" | "retry" | "failed" | "skipped" | "busy" | "paused"

export function backoffSeconds(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), BACKOFF_SECONDS.length) - 1
  return BACKOFF_SECONDS[i]
}

/** Reads the `ac-mail:<code>` code from an error, else a generic code. */
export function reasonFromError(e: unknown): string {
  const msg = String((e as Error)?.message ?? "")
  const m = /ac-mail:([A-Za-z0-9_]{1,40})/.exec(msg)
  return m ? m[1] : "send_failed"
}

/**
 * Key for Medusa's notification record, one per attempt. Our dispatch row is
 * the source of truth for "sent"; Medusa's module skips a key whose record is
 * still `pending` (Medusa 2.23 createNotifications_), so reusing one key
 * across attempts would lose the email after a crash mid-send (AG7-01).
 */
export function idempotencyKey(
  template: string,
  subjectId: string,
  attempt: number
): string {
  return `${template}:${subjectId}:${attempt}`
}

function log(
  deps: DispatchDeps,
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>
) {
  deps.logger[level](formatLog("notifications", event, fields))
}

/** One attempt at a dispatch row. Never throws. */
export async function attemptDispatch(
  deps: DispatchDeps,
  id: string
): Promise<AttemptResult> {
  const now = deps.now ?? Date.now
  let row: DispatchRow | null
  try {
    row = await deps.store.claim(id, LEASE_SECONDS)
  } catch {
    log(deps, "error", "notification.store_unavailable", { dispatch_id: id })
    return "busy"
  }
  if (!row) {
    return "busy"
  }
  const fields = {
    dispatch_id: row.id,
    template: row.template,
    subject_id: row.subject_id,
    attempt: row.attempts,
  }
  const attempt = row.attempts
  /** A stale sender (lease expired, row taken by another) changes nothing. */
  const held = (ok: boolean): boolean => {
    if (!ok) {
      log(deps, "warn", "notification.lease_lost", fields)
    }
    return ok
  }
  const retryOrFail = async (reason: string): Promise<AttemptResult> => {
    if (PERMANENT.has(reason) || attempt >= MAX_ATTEMPTS) {
      if (
        !held(await deps.store.markFinal(row!.id, attempt, "failed", reason))
      ) {
        return "busy"
      }
      log(deps, "error", "notification.failed", { ...fields, reason })
      if (deps.onFailed) {
        try {
          await deps.onFailed(row, reason)
        } catch {
          log(deps, "error", "notification.failed_exception_error", fields)
        }
      }
      return "failed"
    }
    const at = new Date(now() + backoffSeconds(attempt) * 1000)
    if (!held(await deps.store.markRetry(row!.id, attempt, reason, at))) {
      return "busy"
    }
    log(deps, "warn", "notification.retry_scheduled", {
      ...fields,
      reason,
      next_attempt_at: at.toISOString(),
    })
    return "retry"
  }

  try {
    let prepared: Prepared
    try {
      prepared = await deps.prepare(row.template, row.subject_id)
    } catch {
      return await retryOrFail("prepare_failed")
    }
    if (prepared.kind === "skip") {
      if (
        !held(
          await deps.store.markFinal(
            row.id,
            attempt,
            "skipped",
            prepared.reason
          )
        )
      ) {
        return "busy"
      }
      log(deps, "info", "notification.skipped", {
        ...fields,
        reason: prepared.reason,
      })
      return "skipped"
    }
    if (prepared.kind === "not_ready") {
      if (attempt >= MAX_ATTEMPTS) {
        if (
          !held(
            await deps.store.markFinal(
              row.id,
              attempt,
              "skipped",
              prepared.reason
            )
          )
        ) {
          return "busy"
        }
        log(deps, "warn", "notification.skipped", {
          ...fields,
          reason: prepared.reason,
        })
        return "skipped"
      }
      return await retryOrFail(prepared.reason)
    }
    if (prepared.pause) {
      let paused = true
      try {
        paused = deps.isPaused
          ? (await deps.isPaused(prepared.pause)) !== false
          : true
      } catch {
        paused = true
      }
      if (paused) {
        const created = row.created_at?.getTime()
        if (
          created !== undefined &&
          now() - created >= PAUSE_MAX_AGE_SECONDS * 1000 &&
          deps.onPauseExpired
        ) {
          let opened = false
          try {
            await deps.onPauseExpired(row, prepared.pause)
            opened = true
          } catch {
            log(deps, "error", "notification.paused_expiry_failed", fields)
          }
          if (opened) {
            if (
              !held(
                await deps.store.markFinal(
                  row.id,
                  attempt,
                  "skipped",
                  "paused_expired"
                )
              )
            )
              return "busy"
            log(deps, "warn", "notification.paused_expired", {
              ...fields,
              action: prepared.pause.action,
            })
            return "skipped"
          }
        }
        const at = new Date(now() + PAUSE_DEFER_SECONDS * 1000)
        if (!held(await deps.store.markDeferred(row.id, attempt, "paused", at)))
          return "busy"
        log(deps, "warn", "notification.paused", {
          ...fields,
          action: prepared.pause.action,
          next_attempt_at: at.toISOString(),
        })
        return "paused"
      }
    }
    if (prepared.pause && deps.isHardBounced) {
      let bounced = false
      try {
        bounced =
          (await deps.isHardBounced(prepared.to, prepared.pause)) === true
      } catch {
        log(deps, "warn", "notification.bounce_check_failed", fields)
      }
      if (bounced) {
        try {
          if (!deps.onHardBounced) throw new Error("no exception port")
          await deps.onHardBounced(row, prepared.pause)
        } catch {
          log(deps, "error", "notification.bounce_exception_failed", fields)
          return await retryOrFail("hard_bounce_exception_failed")
        }
        if (
          !held(
            await deps.store.markFinal(
              row.id,
              attempt,
              "skipped",
              "hard_bounced"
            )
          )
        )
          return "busy"
        log(deps, "warn", "notification.skipped", {
          ...fields,
          reason: "hard_bounced",
        })
        return "skipped"
      }
    }
    try {
      const res = await deps.send({
        to: prepared.to,
        template: row.template,
        data: prepared.data,
        idempotency_key: idempotencyKey(row.template, row.subject_id, attempt),
      })
      // Marked sent only after the provider call returned.
      if (!held(await deps.store.markSent(row.id, attempt, res.external_id))) {
        return "busy"
      }
      log(deps, "info", "notification.sent", fields)
      return "sent"
    } catch (e) {
      return await retryOrFail(reasonFromError(e))
    }
  } catch {
    // The store itself failed while recording the outcome; the lease expires
    // and the retry job picks the row up again.
    log(deps, "error", "notification.store_unavailable", fields)
    return "busy"
  }
}

/**
 * Creates the dispatch record for an event and makes the first attempt.
 * A duplicate event finds the existing record and sends nothing. Never throws.
 */
export async function enqueueAndAttempt(
  deps: DispatchDeps,
  template: string,
  subjectId: string
): Promise<AttemptResult | "duplicate"> {
  let ensured: { id: string; created: boolean }
  try {
    ensured = await deps.store.ensureDispatch(template, subjectId)
  } catch {
    log(deps, "error", "notification.store_unavailable", {
      template,
      subject_id: subjectId,
    })
    return "busy"
  }
  if (!ensured.created) {
    log(deps, "info", "notification.duplicate", {
      dispatch_id: ensured.id,
      template,
      subject_id: subjectId,
    })
    return "duplicate"
  }
  return attemptDispatch(deps, ensured.id)
}

/** Worker job body: attempts every due row (retries and lost leases). */
export async function runDueDispatches(
  deps: DispatchDeps,
  limit = 50
): Promise<Record<AttemptResult, number>> {
  const counts: Record<AttemptResult, number> = {
    sent: 0,
    retry: 0,
    failed: 0,
    skipped: 0,
    busy: 0,
    paused: 0,
  }
  let ids: string[]
  try {
    ids = await deps.store.listDueIds(limit)
  } catch {
    log(deps, "error", "notification.store_unavailable", {})
    return counts
  }
  for (const id of ids) {
    counts[await attemptDispatch(deps, id)] += 1
  }
  return counts
}
