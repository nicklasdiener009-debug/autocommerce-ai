import { formatLog } from "../stripe-checkout/log"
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

export type Prepared =
  | { kind: "ready"; to: string; data: Record<string, unknown> }
  | { kind: "not_ready"; reason: string }
  | { kind: "skip"; reason: string }

export type DispatchStore = {
  ensureDispatch(
    template: string,
    subjectId: string
  ): Promise<{ id: string; created: boolean }>
  claim(id: string, leaseSeconds: number): Promise<DispatchRow | null>
  listDueIds(limit: number): Promise<string[]>
  markSent(id: string, externalId: string | null): Promise<void>
  markRetry(id: string, reason: string, at: Date): Promise<void>
  markFinal(
    id: string,
    status: "failed" | "skipped",
    reason: string
  ): Promise<void>
}

export type DispatchDeps = {
  store: DispatchStore
  prepare(template: string, subjectId: string): Promise<Prepared>
  send(input: {
    to: string
    template: string
    data: Record<string, unknown>
    idempotency_key: string
  }): Promise<{ external_id: string | null }>
  logger: {
    info(m: string): void
    warn(m: string): void
    error(m: string): void
  }
  now?: () => number
}

export type AttemptResult = "sent" | "retry" | "failed" | "skipped" | "busy"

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

export function idempotencyKey(template: string, subjectId: string): string {
  return `${template}:${subjectId}`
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
  const retryOrFail = async (reason: string): Promise<AttemptResult> => {
    if (PERMANENT.has(reason) || row!.attempts >= MAX_ATTEMPTS) {
      await deps.store.markFinal(row!.id, "failed", reason)
      log(deps, "error", "notification.failed", { ...fields, reason })
      return "failed"
    }
    const at = new Date(now() + backoffSeconds(row!.attempts) * 1000)
    await deps.store.markRetry(row!.id, reason, at)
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
      await deps.store.markFinal(row.id, "skipped", prepared.reason)
      log(deps, "info", "notification.skipped", {
        ...fields,
        reason: prepared.reason,
      })
      return "skipped"
    }
    if (prepared.kind === "not_ready") {
      if (row.attempts >= MAX_ATTEMPTS) {
        await deps.store.markFinal(row.id, "skipped", prepared.reason)
        log(deps, "warn", "notification.skipped", {
          ...fields,
          reason: prepared.reason,
        })
        return "skipped"
      }
      return await retryOrFail(prepared.reason)
    }
    try {
      const res = await deps.send({
        to: prepared.to,
        template: row.template,
        data: prepared.data,
        idempotency_key: idempotencyKey(row.template, row.subject_id),
      })
      await deps.store.markSent(row.id, res.external_id)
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
