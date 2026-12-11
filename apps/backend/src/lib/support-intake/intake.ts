import type { GovernancePort } from "../ops/governance-port"
import {
  checkOrderToken,
  type RequesterDeps,
  type TokenCheck,
} from "./requester"
import { sendAcknowledgement, type AckOutcome, type AckTransport } from "./ack"
import type { ContactBody } from "./schema"
import { localeFor, type AckOptions } from "./templates"

/**
 * Storefront contact intake (AG-010-02). Runs in the app container (the
 * store route), so it may use the support and privacy services, the
 * order-access check and the governance port, and passes plain results
 * between them (contract 3, module containers).
 *
 * Order of effects: the case (support service, channel `contact_form`), the
 * reply address (privacy module), an optional identity check through
 * `order_access` (contract 5.2: only a valid order reference and token
 * verify the case; a privacy request also needs the order's address to
 * match the contact's), the privacy request when asked for, then the acknowledgement
 * behind `customer_message.send`. The caller answers the customer the same
 * way whatever happened here (no enumeration).
 */

export const INTAKE_ACTOR = {
  type: "system" as const,
  id: "storefront_contact",
}

type Actor = typeof INTAKE_ACTOR
type VerifyResult = { verified: true; order_id: string } | { verified: false }

export type IntakeDeps = {
  support: {
    createCase(
      store_id: string,
      input: {
        market?: string | null
        language: "nl" | "de" | "en"
        channel: "contact_form"
        body: string
      },
      actor: Actor
    ): Promise<{ id: string }>
    recordIdentity(
      store_id: string,
      case_id: string,
      result: VerifyResult,
      actor: Actor
    ): Promise<unknown>
  }
  privacy: {
    recordContact(
      store_id: string,
      input: {
        case_id: string
        email: string
        email_hash: string
        language: "nl" | "de" | "en"
      }
    ): Promise<{ id: string }>
    createRequest(
      store_id: string,
      input: {
        kind: "access" | "deletion" | "correction"
        contact_id: string
        case_id: string
      },
      actor: Actor,
      now?: Date
    ): Promise<{ id: string; due_at: Date }>
    recordVerification(
      store_id: string,
      request_id: string,
      result: TokenCheck,
      actor: Actor
    ): Promise<unknown>
    setAckOutcome(
      store_id: string,
      contact_id: string,
      outcome: { status: "sent" | "not_sent"; reason: string }
    ): Promise<unknown>
  }
  identity: RequesterDeps
  governance: GovernancePort
  transport: AckTransport | null
  ackOptions: AckOptions
  hashEmail(email: string): string
  now?: () => Date
}

export type IntakeResult = {
  case_id: string
  contact_id: string
  request_id: string | null
  identity: "not_given" | "verified" | "failed"
  ack: AckOutcome
}

export async function handleContact(
  deps: IntakeDeps,
  store_id: string,
  body: ContactBody
): Promise<IntakeResult> {
  const now = deps.now?.() ?? new Date()
  const market = body.market ?? null
  const kase = await deps.support.createCase(
    store_id,
    {
      market,
      language: body.language,
      channel: "contact_form",
      body: body.message,
    },
    INTAKE_ACTOR
  )
  const contact = await deps.privacy.recordContact(store_id, {
    case_id: kase.id,
    email: body.email,
    email_hash: deps.hashEmail(body.email),
    language: body.language,
  })

  let check: TokenCheck | null = null
  if (body.order_ref && body.token) {
    check = await checkOrderToken(
      deps.identity,
      { order_ref: body.order_ref, token: body.token },
      store_id,
      deps.hashEmail
    )
    const verify: VerifyResult = check.verified
      ? { verified: true, order_id: check.order_id }
      : { verified: false }
    await deps.support.recordIdentity(store_id, kase.id, verify, INTAKE_ACTOR)
  }

  let request: { id: string; due_at: Date } | null = null
  if (body.topic === "privacy_request" && body.privacy_kind) {
    request = await deps.privacy.createRequest(
      store_id,
      { kind: body.privacy_kind, contact_id: contact.id, case_id: kase.id },
      INTAKE_ACTOR,
      now
    )
    if (check)
      await deps.privacy.recordVerification(
        store_id,
        request.id,
        check,
        INTAKE_ACTOR
      )
  }

  const ack = await sendAcknowledgement(
    {
      governance: deps.governance,
      transport: deps.transport,
      options: deps.ackOptions,
      now: () => now,
    },
    {
      store_id,
      market,
      contact_id: contact.id,
      to: body.email,
      data: {
        locale: localeFor(body.language),
        kind: request ? "privacy_request" : "question",
        reference: request ? request.id : kase.id,
        due_date: request
          ? new Date(request.due_at).toISOString().slice(0, 10)
          : undefined,
      },
    }
  )
  await deps.privacy.setAckOutcome(store_id, contact.id, {
    status: ack.status,
    reason: ack.reason,
  })

  return {
    case_id: kase.id,
    contact_id: contact.id,
    request_id: request?.id ?? null,
    identity:
      check === null ? "not_given" : check.verified ? "verified" : "failed",
    ack,
  }
}
