import { timingSafeEqual } from "node:crypto"
import type {
  Authorization,
  GovernancePort,
  PauseScope,
} from "../ops/governance-port"
import { isEmailTwin } from "../email/canonical"
import { findProhibited } from "./draft"
import { redactForHandoff } from "./handoff"

/**
 * Governed send of a staff reply (AG-010-36, contract 5.4 / 6.5). A reply
 * leaves only when every check passes, in this order, and nothing is sent
 * on any refusal or error (fail closed):
 *
 * 1. the case is in the caller's store (404 otherwise) and not closed;
 * 2. the message is an approved reply of that case; a reply already sent
 *    answers the recorded outcome (idempotent replay), an attempt without a
 *    confirmed outcome is never repeated automatically;
 * 3. the copy check of drafts passes on the stored text (no refund,
 *    discount or exception promises, action claims, delivery dates, unstored
 *    tracking numbers);
 * 4. a case whose customer text tries to steer the system (classifier
 *    signals or hidden text) needs the explicit `confirm_injection_review`;
 * 5. the reply address is the case's own intake contact (privacy module,
 *    same store), not erased, and its stored HMAC (SUPPORT_EMAIL_HASH_KEY)
 *    still matches the address;
 * 6. identity is not in doubt: no failed verification, no
 *    `identity_uncertain`, no sender/order mismatch; when the case has a
 *    verified order, the order belongs to the store and its e-mail hashes to
 *    the contact's hash (the reply never goes to an address other than the
 *    order's);
 * 7. no governance pause stops `customer_message.send` for the store;
 * 8. governance `authorize` answers allow (deny 403, approval 202,
 *    unavailable 503);
 * 9. the attempt is claimed under the case lock (append-only event), sent
 *    through the notification module and its outcome recorded and
 *    confirmed to governance.
 *
 * Effect mode is "simulation" unless the existing live-send switch is on
 * (MAIL_TRANSPORT=smtp, the same switch the fulfilment notices use). Events
 * and governance params carry ids and codes only, never the address or text.
 */

export const REPLY_ACTION = "customer_message.send"
export const REPLY_TEMPLATE = "support-reply"

/** Classifier signals that mean the customer text tries to steer the system. */
export const INJECTION_SIGNALS = [
  "instruction_like_text",
  "obfuscated_text",
] as const

/** Transport codes that fail before the server accepted the message (safe to retry). */
const BEFORE_ACCEPT = new Set([
  "smtp_4xx",
  "smtp_5xx",
  "econnrefused",
  "econnection",
  "enotfound",
  "edns",
  "eauth",
  "etls",
  "eenvelope",
  "unknown_template",
  "invalid_recipient",
])

type Case = {
  id: string
  store_id: string
  market: string | null
  language: "nl" | "de" | "en"
  status: string
  order_id: string | null
  identity_state: string
  signals: string[]
  escalation_reasons: string[]
  sender_matches_order: boolean | null
  messages: { id: string; direction: string; body: string }[]
  events: { type: string; data: Record<string, unknown> | null }[]
}

export type ReplySendDeps = {
  support: {
    getCase(store_id: string, case_id: string): Promise<Case>
    beginReplySend(
      store_id: string,
      case_id: string,
      message_id: string,
      attempt: number,
      actor: { type: "admin"; id: string },
      data: Record<string, string>
    ): Promise<{ state: "claimed" | "sent" }>
    finishReplySend(
      store_id: string,
      case_id: string,
      message_id: string,
      outcome: "sent" | "failed" | "uncertain",
      actor: { type: "admin"; id: string },
      data: Record<string, string>
    ): Promise<void>
  }
  /** The case's intake contact in this store (privacy module), or null. */
  contactForCase(
    store_id: string,
    case_id: string
  ): Promise<{
    id: string
    email: string | null
    email_hash: string | null
    erased_at: Date | null
  } | null>
  /** Sales channel and e-mail of an order, or null. */
  orderEmail(
    order_id: string
  ): Promise<{ sales_channel_id: string | null; email: string | null } | null>
  /** HMAC of an address under SUPPORT_EMAIL_HASH_KEY (throws when it cannot hash). */
  hashEmail(email: string): string
  /** Fail closed: true on any doubt (lib/ops/pause-guard). */
  isPaused(scope: PauseScope): Promise<boolean>
  governance: GovernancePort
  mail: {
    effectMode(): "live" | "simulation"
    send(input: {
      to: string
      template: string
      data: Record<string, unknown>
      idempotency_key: string
    }): Promise<void>
  }
  now?: () => Date
}

export type ReplySendInput = {
  store_id: string
  case_id: string
  message_id: string
  user_id: string
  confirm_injection_review?: boolean
  approval_id?: string
}

export type ReplySendResult =
  | {
      ok: true
      status: 200
      body: {
        result: "sent"
        effect_mode: "live" | "simulation"
        replayed: boolean
        message_id: string
      }
    }
  | {
      ok: false
      status: 202 | 403 | 404 | 409 | 502 | 503
      body: { code: string; message: string; [k: string]: unknown }
    }

const refuse = (
  status: 202 | 403 | 404 | 409 | 502 | 503,
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): ReplySendResult => ({
  ok: false,
  status,
  body: { code, message, ...extra },
})

const SEND_EVENTS = new Set([
  "reply_send_started",
  "reply_sent",
  "reply_send_failed",
  "reply_send_uncertain",
])

/** Last send event of a message and how many attempts started (from case history). */
export function replySendHistory(
  events: Case["events"],
  message_id: string
): { last: string | null; started: number } {
  const mine = events.filter(
    (e) => SEND_EVENTS.has(e.type) && e.data?.message_id === message_id
  )
  return {
    last: mine.length ? mine[mine.length - 1].type : null,
    started: mine.filter((e) => e.type === "reply_send_started").length,
  }
}

/** True when the customer text of the case shows signs of steering the system. */
export function injectionFlagged(c: Pick<Case, "signals" | "messages">) {
  return (
    (c.signals ?? []).some((s) =>
      (INJECTION_SIGNALS as readonly string[]).includes(s)
    ) ||
    c.messages.some(
      (m) =>
        m.direction === "inbound" &&
        redactForHandoff(m.body ?? "").hidden_text_removed
    )
  )
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function safeHash(deps: ReplySendDeps, email: string): string | null {
  try {
    return deps.hashEmail(email)
  } catch {
    return null
  }
}

function mailCode(e: unknown): string {
  const m = /ac-mail:([A-Za-z0-9_]{1,40})/.exec(
    String((e as Error)?.message ?? "")
  )
  return m ? m[1].toLowerCase() : "send_failed"
}

export async function sendSupportReply(
  deps: ReplySendDeps,
  input: ReplySendInput
): Promise<ReplySendResult> {
  const { store_id, case_id, message_id } = input
  const actor = { type: "admin" as const, id: input.user_id }

  // 1-2. Case (store-scoped; another store's case is 404 from the module).
  const c = await deps.support.getCase(store_id, case_id)
  if (c.status === "closed")
    return refuse(409, "case_closed", "support case is closed")
  const message = c.messages.find((m) => m.id === message_id)
  if (
    !message ||
    !["outbound_draft", "outbound_approved"].includes(message.direction)
  )
    return refuse(404, "message_not_found", "reply not found")
  if (message.direction !== "outbound_approved")
    return refuse(
      409,
      "reply_not_approved",
      "only an approved reply can be sent"
    )
  const history = replySendHistory(c.events, message_id)
  const effect_mode = deps.mail.effectMode()
  if (history.last === "reply_sent")
    return {
      ok: true,
      status: 200,
      body: { result: "sent", effect_mode, replayed: true, message_id },
    }
  if (
    history.last === "reply_send_started" ||
    history.last === "reply_send_uncertain"
  )
    return refuse(
      409,
      "send_outcome_unknown",
      "an earlier send of this reply has no confirmed outcome; check the mail log before anything else"
    )

  // 3. Copy check on the stored text.
  const prohibited = findProhibited(message.body)
  if (prohibited.length)
    return refuse(
      409,
      "draft_blocked",
      `reply refused: ${prohibited.join(", ")}`,
      {
        prohibited,
      }
    )

  // 4. Steering markers need an explicit human confirmation.
  if (injectionFlagged(c) && input.confirm_injection_review !== true)
    return refuse(
      409,
      "confirmation_required",
      "the customer text tries to steer the system; confirm that you reviewed the reply (confirm_injection_review)"
    )

  // 5. Reply address: the case's own contact, HMAC re-checked.
  const contact = await deps.contactForCase(store_id, case_id)
  if (!contact || contact.erased_at || !contact.email || !contact.email_hash)
    return refuse(409, "contact_unavailable", "the case has no reply address")
  const hash = safeHash(deps, contact.email)
  // The address that is sent to must be the canonical one that was hashed
  // (no invisible, full-width or other look-alike twin of it).
  if (
    !hash ||
    !sameHash(hash, contact.email_hash) ||
    isEmailTwin(contact.email)
  )
    return refuse(
      409,
      "contact_unverified",
      "the reply address does not match its stored hash"
    )

  // 6. Identity not in doubt; a verified order must belong to the address.
  if (
    c.identity_state === "failed" ||
    c.sender_matches_order === false ||
    (c.escalation_reasons ?? []).includes("identity_uncertain")
  )
    return refuse(
      409,
      "identity_unverified",
      "the customer's identity is in doubt; reply through a verified channel"
    )
  if (c.order_id) {
    if (c.identity_state !== "verified_order_token")
      return refuse(409, "identity_unverified", "the order is not verified")
    const order = await deps.orderEmail(c.order_id).catch(() => null)
    const orderHash =
      order && order.sales_channel_id === store_id && order.email
        ? safeHash(deps, order.email)
        : null
    if (!orderHash || !sameHash(orderHash, contact.email_hash))
      return refuse(
        409,
        "identity_unverified",
        "the reply address is not the verified order's address"
      )
  }

  // 7. Pause (fail closed).
  if (await deps.isPaused({ action: REPLY_ACTION, store_id }))
    return refuse(
      409,
      "paused",
      `${REPLY_ACTION} is paused by an active governance pause`,
      {
        action: REPLY_ACTION,
      }
    )

  // 8. Governance, per attempt.
  const attempt = history.started + 1
  const idempotency_key = `support_reply:${message_id}:${attempt}`
  let auth: Authorization
  try {
    auth = await deps.governance.authorize({
      actor,
      action: REPLY_ACTION,
      store_id,
      market: c.market,
      resource: { type: "support_message", id: message_id },
      effect_mode,
      // No personal data and no text: ids, template and language only.
      params: {
        case_id,
        message_id,
        template: REPLY_TEMPLATE,
        language: c.language,
      },
      risk: "medium",
      data_observed_at: (deps.now?.() ?? new Date()).toISOString(),
      approval_id: input.approval_id,
      idempotency_key,
    })
  } catch {
    return refuse(
      503,
      "governance_unavailable",
      "governance did not answer; nothing was sent"
    )
  }
  if (auth.decision === "deny")
    return refuse(403, "governance_denied", "governance denied this message", {
      reasons: auth.reasons,
    })
  if (auth.decision !== "allow")
    return refuse(
      202,
      "approval_required",
      "this message needs an approval first",
      {
        approval_request_id: auth.approval_request_id,
      }
    )

  // 9. Claim, send, record.
  const audit = {
    effect_mode,
    idempotency_key,
    policy_version: auth.policy_version,
  }
  const claim = await deps.support.beginReplySend(
    store_id,
    case_id,
    message_id,
    attempt,
    actor,
    audit
  )
  if (claim.state === "sent")
    return {
      ok: true,
      status: 200,
      body: { result: "sent", effect_mode, replayed: true, message_id },
    }
  const ref = { idempotency_key }
  // Re-read the contact after the claim: an erasure or change since step 5
  // stops the send (recorded as failed; a later attempt is refused at step 5).
  const current = await deps.contactForCase(store_id, case_id).catch(() => null)
  if (
    !current ||
    current.erased_at ||
    current.id !== contact.id ||
    current.email !== contact.email ||
    current.email_hash !== contact.email_hash
  ) {
    await deps.support.finishReplySend(
      store_id,
      case_id,
      message_id,
      "failed",
      actor,
      { ...audit, reason: "contact_changed" }
    )
    await deps.governance
      .confirm(ref, { status: "failed" })
      .catch(() => undefined)
    return refuse(
      409,
      "contact_unavailable",
      "the reply address changed or was erased; nothing was sent"
    )
  }
  try {
    await deps.mail.send({
      to: contact.email,
      template: REPLY_TEMPLATE,
      data: { language: c.language, reference: case_id, body: message.body },
      idempotency_key,
    })
  } catch (e) {
    const code = mailCode(e)
    const before = BEFORE_ACCEPT.has(code)
    await deps.support.finishReplySend(
      store_id,
      case_id,
      message_id,
      before ? "failed" : "uncertain",
      actor,
      { ...audit, reason: code }
    )
    await deps.governance
      .confirm(ref, { status: before ? "failed" : "uncertain" })
      .catch(() => undefined)
    return before
      ? refuse(
          502,
          "send_failed",
          "the mail transport refused the message; you may try again",
          { reason: code }
        )
      : refuse(
          502,
          "send_outcome_unknown",
          "the send outcome is unknown; it will not be repeated automatically",
          { reason: code }
        )
  }
  await deps.support.finishReplySend(
    store_id,
    case_id,
    message_id,
    "sent",
    actor,
    audit
  )
  await deps.governance
    .confirm(ref, { status: "succeeded" })
    .catch(() => undefined)
  return {
    ok: true,
    status: 200,
    body: { result: "sent", effect_mode, replayed: false, message_id },
  }
}
