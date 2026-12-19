import { MedusaError } from "@medusajs/framework/utils"
import type { GovernancePort } from "../ops/governance-port"
import {
  ACK_TEMPLATE_ID,
  renderAck,
  type AckData,
  type AckOptions,
  type RenderedAck,
} from "./templates"

/**
 * Acknowledgement of a storefront contact request (AG-010-02). Sending a
 * customer message is governance action `customer_message.send` (contract
 * 5.4, level 0 by default): the e-mail goes out only on `allow`, through a
 * configured transport, and the outcome is confirmed to governance. With no
 * transport configured nothing is authorised or sent. The only transport in
 * this package is the in-process test transport (NODE_ENV=test); a real one
 * is an integration step after an owner decision.
 */

export type AckMessage = RenderedAck & {
  to: string
  template: string
  idempotency_key: string
}

export interface AckTransport {
  /** "test" records in memory and counts as a simulation for governance. */
  readonly kind: "test" | "live"
  send(message: AckMessage): Promise<void>
}

export type AckOutcome =
  | { status: "sent"; reason: "sent" }
  | {
      status: "not_sent"
      reason:
        | "transport_not_configured"
        | "governance_denied"
        | "approval_required"
        | "governance_unavailable"
        | "transport_failed"
        | "render_failed"
    }

const state: { outbox: AckMessage[]; failNext: number } = ((
  globalThis as any
).__acSupportAckOutbox ??= { outbox: [], failNext: 0 })

/** What the test transport "sent" (tests only). */
export const testAckOutbox: AckMessage[] = state.outbox

export function resetTestAckOutbox() {
  state.outbox.length = 0
  state.failNext = 0
}

/** The next `n` test sends fail. */
export function failNextTestAcks(n: number) {
  state.failNext = n
}

export class TestAckTransport implements AckTransport {
  readonly kind = "test" as const
  constructor(env: Record<string, string | undefined> = process.env) {
    if (env.NODE_ENV !== "test")
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "the test acknowledgement transport runs only in tests"
      )
  }
  async send(message: AckMessage): Promise<void> {
    if (state.failNext > 0) {
      state.failNext -= 1
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "test_transport_failure"
      )
    }
    if (state.outbox.some((m) => m.idempotency_key === message.idempotency_key))
      return
    state.outbox.push(message)
  }
}

/** SUPPORT_ACK_TRANSPORT=test (tests only); anything else: no transport. */
export function ackTransportFromEnv(
  env: Record<string, string | undefined> = process.env
): AckTransport | null {
  return env.SUPPORT_ACK_TRANSPORT === "test" && env.NODE_ENV === "test"
    ? new TestAckTransport(env)
    : null
}

/**
 * Send tries per acknowledgement (B140-05b G7). The address exists only in
 * this request, so a transient transport failure is retried here, with the
 * same idempotency key (a transport must drop a key it already accepted).
 */
export const ACK_SEND_ATTEMPTS = 3

export const ACK_ACTOR = { type: "system" as const, id: "support_intake" }

export async function sendAcknowledgement(
  deps: {
    governance: GovernancePort
    transport: AckTransport | null
    options: AckOptions
    now?: () => Date
  },
  input: {
    store_id: string
    market: string | null
    contact_id: string
    to: string
    data: AckData
  }
): Promise<AckOutcome> {
  if (!deps.transport)
    return { status: "not_sent", reason: "transport_not_configured" }
  let rendered: RenderedAck
  try {
    rendered = renderAck(input.data, deps.options)
  } catch {
    return { status: "not_sent", reason: "render_failed" }
  }
  const idempotency_key = `support_ack:${input.contact_id}`
  let auth
  try {
    auth = await deps.governance.authorize({
      actor: ACK_ACTOR,
      action: "customer_message.send",
      store_id: input.store_id,
      market: input.market,
      resource: { type: "intake_contact", id: input.contact_id },
      effect_mode: deps.transport.kind === "test" ? "simulation" : "live",
      // No personal data: template, locale and kind only.
      params: {
        template: ACK_TEMPLATE_ID,
        locale: input.data.locale,
        kind: input.data.kind,
      },
      risk: "low",
      // The acknowledgement relies only on the request just received.
      data_observed_at: (deps.now?.() ?? new Date()).toISOString(),
      idempotency_key,
    })
  } catch {
    return { status: "not_sent", reason: "governance_unavailable" }
  }
  if (auth.decision === "deny")
    return { status: "not_sent", reason: "governance_denied" }
  if (auth.decision !== "allow")
    return { status: "not_sent", reason: "approval_required" }
  let sent = false
  for (let i = 0; i < ACK_SEND_ATTEMPTS && !sent; i++) {
    try {
      await deps.transport.send({
        ...rendered,
        to: input.to,
        template: ACK_TEMPLATE_ID,
        idempotency_key,
      })
      sent = true
    } catch {
      // retried with the same key
    }
  }
  if (!sent) {
    await deps.governance
      .confirm({ idempotency_key }, { status: "failed" })
      .catch(() => undefined)
    return { status: "not_sent", reason: "transport_failed" }
  }
  await deps.governance
    .confirm({ idempotency_key }, { status: "succeeded" })
    .catch(() => undefined)
  return { status: "sent", reason: "sent" }
}
