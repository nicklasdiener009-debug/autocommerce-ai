import type {
  Authorization,
  GovernanceActor,
} from "../../lib/ops/governance-port"
import type { NoticeRow } from "../../modules/order-ops/service"
import { FULFILMENT_TEMPLATES } from "../../modules/notifications/templates/fulfilment"
import type { OrderOpsDeps } from "./deps"
import { backoffMs, noticeSuperseded, reasonCode } from "./rules"

/**
 * Customer fulfilment notices (commerce-operations.md 4.8). One row per
 * order and event (unique dedupe key) in order_ops; each send attempt:
 * claim (`sending`, committed) → read recipient and data from Medusa →
 * governance `customer_message.send` (act only on allow) → the existing
 * mail path (Medusa Notification module, `email` channel, ac-email
 * provider) with idempotency key `<template>:<notice>:<attempt>` → record →
 * confirm. A send error that is not a permanent rejection is settled from
 * the notification record first (success → sent, failure or no record →
 * retry with the next key, pending or unreadable → uncertain). A crashed sender's `sending` row is resolved from Medusa's
 * notification record, never re-sent blindly: success → sent, explicit
 * failure or no record → retry, pending → uncertain (an admin decides).
 */

export const NOTICE_MAX_ATTEMPTS = 4
const BACKOFF = { base_ms: 60_000, cap_ms: 3_600_000 }
/** Provider codes that retrying cannot fix. */
const PERMANENT = new Set(["smtp_5xx", "unknown_template", "invalid_recipient"])

export type NoticeResult =
  | "sent"
  | "retry"
  | "failed"
  | "skipped"
  | "denied"
  | "awaiting_approval"
  | "uncertain"
  | "busy"

export const noticeKey = (n: Pick<NoticeRow, "id" | "kind" | "attempts">) =>
  `${FULFILMENT_TEMPLATES[n.kind]}:${n.id}:${n.attempts}`

/** Reads the `ac-mail:<code>` code from an error, else a generic code. */
function mailCode(e: unknown): string {
  const m = /ac-mail:([A-Za-z0-9_]{1,40})/.exec(
    String((e as Error)?.message ?? "")
  )
  return m ? m[1].toLowerCase() : "send_failed"
}

/** One send attempt for a due pending notice. Never throws. */
export async function sendNotice(
  deps: OrderOpsDeps,
  notice_id: string,
  /** `actor`: the admin who asked for this attempt (admin send route); else the system. */
  opts: { approval_id?: string; actor?: GovernanceActor } = {}
): Promise<NoticeResult> {
  let n: NoticeRow | null
  try {
    n = await deps.store.claimNotice({
      notice_id,
      lease_ms: deps.config.notice_lease_ms,
    })
  } catch {
    return "busy"
  }
  if (!n) return "busy"
  const notice = n
  const attempt = notice.attempts
  const fields = {
    notice_id: notice.id,
    order_id: notice.order_id,
    kind: notice.kind,
    attempt,
  }
  const finish = async (
    status:
      | "sent"
      | "pending"
      | "failed"
      | "skipped"
      | "denied"
      | "awaiting_approval"
      | "uncertain",
    reason: string,
    extra: {
      next_attempt_at?: Date
      approval_request_id?: string
      effect_mode?: "live" | "simulation"
    } = {}
  ) => {
    const r = await deps.store.finishNotice({
      notice_id: notice.id,
      attempt,
      status,
      reason,
      ...extra,
    })
    if (!r) deps.log("warn", "notice.lease_lost", fields)
    return r
  }
  const retryOrFail = async (reason: string): Promise<NoticeResult> => {
    if (PERMANENT.has(reason) || attempt >= NOTICE_MAX_ATTEMPTS) {
      await finish("failed", reason)
      deps.log("warn", "notice.failed", { ...fields, reason })
      if (reason === "governance_unavailable") {
        const opened = await deps.openException({
          kind: "governance_denied",
          severity: "medium",
          store_id: notice.store_id,
          order_id: notice.order_id,
          subject_type: "order_notice",
          subject_id: notice.id,
          dedupe_key: `governance_denied:${notice.id}:governance_unavailable`,
          reason_code: "governance_unavailable",
          evidence: { notice_kind: notice.kind, attempts: attempt },
          responsible_role: "operations",
          recommended_action:
            "Check the governance module, then requeue the notice (POST /admin/ac/order-ops/notices/:id/send).",
          retry_eligible: true,
          approval_required: false,
        })
        if (!opened)
          deps.log("warn", "exception.open_failed", {
            ...fields,
            reason,
          })
      }
      return "failed"
    }
    await finish("pending", reason, {
      next_attempt_at: new Date(
        deps.now().getTime() +
          backoffMs(attempt - 1, BACKOFF.base_ms, BACKOFF.cap_ms)
      ),
    })
    return "retry"
  }
  try {
    let prepared: Awaited<ReturnType<OrderOpsDeps["mail"]["prepare"]>>
    try {
      const { notices } = await deps.store.history(
        notice.order_id,
        notice.store_id
      )
      if (
        noticeSuperseded(
          notice.kind,
          notices.filter((x) => x.id !== notice.id).map((x) => x.kind)
        )
      ) {
        await finish("skipped", "superseded")
        return "skipped"
      }
      prepared = await deps.mail.prepare(notice)
    } catch {
      return await retryOrFail("prepare_failed")
    }
    if (prepared.kind === "skip") {
      await finish("skipped", prepared.reason)
      return "skipped"
    }
    const effect_mode = deps.mail.effectMode()
    const ref = { idempotency_key: notice.governance_key! }
    let auth: Authorization
    try {
      auth = await deps.governance.authorize({
        actor: opts.actor ?? { type: "system", id: "order_ops_notices" },
        action: "customer_message.send",
        store_id: notice.store_id,
        market: prepared.market,
        data_observed_at: deps.now().toISOString(),
        resource: { type: "order_notice", id: notice.id },
        effect_mode,
        params: {
          notice_id: notice.id,
          order_id: notice.order_id,
          kind: notice.kind,
          template: prepared.template,
        },
        risk: "low",
        approval_id: opts.approval_id,
        idempotency_key: ref.idempotency_key,
      })
    } catch {
      // Fail closed (nothing is sent) but not final: governance being down
      // is transient, so retry with backoff and alert once it keeps failing.
      return await retryOrFail("governance_unavailable")
    }
    if (auth.decision === "deny") {
      const why = reasonCode(auth.reasons[0], "governance_denied")
      await finish("denied", why, { effect_mode })
      // Parked notices are visible: a warning per notice and one open
      // exception per store (deduped), not a silent stop (review M2).
      deps.log("warn", "notice.parked", {
        ...fields,
        status: "denied",
        reason: why,
      })
      const opened = await deps.openException({
        kind: "governance_denied",
        severity: "low",
        store_id: notice.store_id,
        order_id: null,
        subject_type: "store",
        subject_id: notice.store_id,
        dedupe_key: `governance_denied:${notice.store_id}:customer_message.send`,
        reason_code: "customer_notices_denied",
        evidence: { action: "customer_message.send", reason: why },
        responsible_role: "operations",
        recommended_action:
          "Customer fulfilment notices are denied by governance (customer_message.send). Raise its level or approve, then requeue the notices.",
        retry_eligible: false,
        approval_required: false,
      })
      if (!opened)
        deps.log("warn", "exception.open_failed", { ...fields, reason: why })
      return "denied"
    }
    if (auth.decision === "require_approval") {
      await finish("awaiting_approval", "approval_required", {
        effect_mode,
        approval_request_id: reasonCode(
          auth.approval_request_id,
          "approval_request"
        ),
      })
      deps.log("warn", "notice.parked", {
        ...fields,
        status: "awaiting_approval",
      })
      return "awaiting_approval"
    }
    try {
      await deps.mail.send({
        to: prepared.to,
        template: prepared.template,
        data: prepared.data as unknown as Record<string, unknown>,
        idempotency_key: noticeKey(notice),
      })
    } catch (e) {
      const code = mailCode(e)
      // A permanent provider rejection is a definite failure. Any other error
      // is ambiguous (the provider may have accepted the message before it):
      // settle it from Medusa's notification record before a retry, never
      // with a new key blindly.
      // `not_confirmed`: the provider ran but its record was not marked
      // success, so the mail may have gone out: uncertain, never retried.
      const outcome = PERMANENT.has(code)
        ? "failure"
        : code === "not_confirmed"
          ? "pending"
          : await deps.mail.lookup(noticeKey(notice)).catch(() => "pending")
      if (outcome === "success") {
        await finish("sent", "sent_after_error", { effect_mode })
        await deps.governance
          .confirm(ref, { status: "succeeded" })
          .catch(() => undefined)
        deps.log("info", "notice.sent", { ...fields, effect_mode })
        return "sent"
      }
      if (outcome === "pending") {
        await finish("uncertain", "send_outcome_unknown", { effect_mode })
        await deps.governance
          .confirm(ref, { status: "uncertain" })
          .catch(() => undefined)
        deps.log("warn", "notice.uncertain", fields)
        return "uncertain"
      }
      await deps.governance
        .confirm(ref, { status: "failed" })
        .catch(() => undefined)
      return await retryOrFail(code)
    }
    await finish("sent", "sent", { effect_mode })
    await deps.governance
      .confirm(ref, { status: "succeeded" })
      .catch(() => undefined)
    deps.log("info", "notice.sent", { ...fields, effect_mode })
    return "sent"
  } catch {
    // The store failed while recording: the lease expires and the crash sweep resolves the row.
    deps.log("warn", "notice.store_unavailable", fields)
    return "busy"
  }
}

/** Sends due notices (optionally of one order). Returns how many were sent. Never throws. */
export async function sendDueNotices(
  deps: OrderOpsDeps,
  input: { limit: number; order_id?: string }
): Promise<number> {
  let ids: string[]
  try {
    ids = await deps.store.listDueNotices(input)
  } catch {
    return 0
  }
  let sent = 0
  for (const id of ids) if ((await sendNotice(deps, id)) === "sent") sent++
  return sent
}

/**
 * Resolves notices whose sender crashed mid-attempt (lease expired in
 * `sending`) from Medusa's notification record for that attempt's key.
 * Returns how many were resolved. Never throws.
 */
export async function recoverExpiredNotices(
  deps: OrderOpsDeps,
  input: { limit: number }
): Promise<number> {
  let rows: NoticeRow[]
  try {
    rows = await deps.store.listExpiredNotices(input)
  } catch {
    return 0
  }
  let resolved = 0
  for (const n of rows) {
    const ref = {
      idempotency_key:
        n.governance_key ?? `notice:${n.id}:attempt:${n.attempts}`,
    }
    try {
      const status = await deps.mail.lookup(noticeKey(n))
      const base = { notice_id: n.id, attempt: n.attempts, expired: true }
      let r: NoticeRow | null
      if (status === "success") {
        r = await deps.store.finishNotice({
          ...base,
          status: "sent",
          reason: "sent_recovered",
        })
        await deps.governance
          .confirm(ref, { status: "succeeded" })
          .catch(() => undefined)
      } else if (status === "failure" || status === null) {
        // Nothing reached the provider (no record) or it failed explicitly: safe to retry.
        const exhausted = n.attempts >= NOTICE_MAX_ATTEMPTS
        r = await deps.store.finishNotice({
          ...base,
          status: exhausted ? "failed" : "pending",
          reason:
            status === null ? "sender_crashed_before_send" : "send_failed",
          next_attempt_at: deps.now(),
        })
        await deps.governance
          .confirm(ref, { status: "failed" })
          .catch(() => undefined)
      } else {
        r = await deps.store.finishNotice({
          ...base,
          status: "uncertain",
          reason: "send_outcome_unknown",
        })
        await deps.governance
          .confirm(ref, { status: "uncertain" })
          .catch(() => undefined)
        deps.log("warn", "notice.uncertain", {
          notice_id: n.id,
          order_id: n.order_id,
        })
      }
      if (r) resolved++
    } catch {
      deps.log("warn", "notice.recover_failed", { notice_id: n.id })
    }
  }
  return resolved
}
