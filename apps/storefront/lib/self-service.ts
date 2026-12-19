// Customer self-service requests (contract section 15, AG-016-02): pure form
// parsing and answer mapping. The server actions call the backend; nothing
// here touches cookies, the network or personal data beyond the arguments.
import type { Locale } from "@/i18n/config"
import { marketCountry } from "@/i18n/config"

/** "withdraw": the online withdrawal function (§ 356a BGB, Art. 11a CRD; B162-04a). */
export type ServiceKind = "cancel" | "return" | "privacy" | "withdraw"

export const CANCEL_REASONS = [
  "changed_mind",
  "ordered_by_mistake",
  "delivery_too_slow",
  "other",
] as const
export const RETURN_REASONS = [
  "changed_mind",
  "damaged",
  "defective",
  "wrong_item",
  "not_as_described",
  "late_delivery",
  "other",
] as const
export const PRIVACY_KINDS = ["access", "deletion"] as const

export type ServiceFieldError =
  "required" | "invalid_email" | "invalid_order_number" | "no_items"

export type ServiceOutcome =
  | "received"
  /** Withdrawal received, but the acknowledgement e-mail is not out yet (B170-03). */
  | "received_ack_pending"
  | "not_found"
  | "not_cancellable"
  | "already_requested"
  | "rate_limited"
  | "invalid"
  | "unavailable"

export type ServiceField =
  "display_id" | "email" | "reason" | "kind" | "message" | "lines" | "name"

/** One returnable order line, as the order-lines route answers it. */
export interface ReturnLine {
  order_line_id: string
  quantity: number
  returnable_quantity: number
}

/** What the picker shows: null until the customer asked for their items. */
export interface LinesState {
  lines: ReturnLine[] | null
  outcome: ServiceOutcome | null
}

export const emptyLinesState: LinesState = { lines: null, outcome: null }

const LINE_ID = /^[A-Za-z0-9_-]{1,128}$/
export const QTY_PREFIX = "qty_"

/**
 * Quantities the customer picked (form fields qty_<line id>), units above 0
 * only, in form order. Whole numbers only; anything else counts as 0.
 */
export function parsePickedLines(
  entries: Iterable<[string, unknown]>
): { order_line_id: string; quantity: number }[] {
  const out: { order_line_id: string; quantity: number }[] = []
  for (const [name, value] of entries) {
    if (!name.startsWith(QTY_PREFIX) || typeof value !== "string") continue
    const id = name.slice(QTY_PREFIX.length)
    if (!LINE_ID.test(id) || !/^\d{1,4}$/.test(value.trim())) continue
    const quantity = Number(value.trim())
    if (quantity >= 1) out.push({ order_line_id: id, quantity })
  }
  return out
}

/** Keeps only well-formed lines from the order-lines answer. */
export function readReturnLines(data: unknown): ReturnLine[] {
  const raw = (data as { lines?: unknown } | null)?.lines
  if (!Array.isArray(raw)) return []
  return raw.flatMap((l: Record<string, unknown>) =>
    typeof l?.order_line_id === "string" &&
    LINE_ID.test(l.order_line_id) &&
    Number.isInteger(l.quantity) &&
    Number.isInteger(l.returnable_quantity)
      ? [
          {
            order_line_id: l.order_line_id,
            quantity: l.quantity as number,
            returnable_quantity: Math.max(0, l.returnable_quantity as number),
          },
        ]
      : []
  )
}

export interface ServiceState {
  outcome: ServiceOutcome | null
  /** What the form shows again after a failed submit (never put in a URL). */
  values: Partial<Record<ServiceField, string>>
  fieldErrors: Partial<Record<ServiceField, ServiceFieldError>>
}

export const emptyServiceState: ServiceState = {
  outcome: null,
  values: {},
  fieldErrors: {},
}

export const MAX_MESSAGE = 2000
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

type FormLike = { get(name: string): unknown }

function text(form: FormLike, name: string): string {
  const value = form.get(name)
  return typeof value === "string" ? value.trim() : ""
}

export interface ParsedService {
  values: ServiceState["values"]
  fieldErrors: ServiceState["fieldErrors"]
  display_id?: number
  email: string
  reason: string
  kind: string
  message: string
  name: string
}

export function parseServiceForm(
  kind: ServiceKind,
  form: FormLike
): ParsedService {
  const email = text(form, "email").toLowerCase()
  const displayRaw = text(form, "display_id").replace(/^#/, "")
  const reasons = kind === "cancel" ? CANCEL_REASONS : RETURN_REASONS
  const reasonRaw = text(form, "reason")
  const reason = (reasons as readonly string[]).includes(reasonRaw)
    ? reasonRaw
    : "other"
  const kindRaw = text(form, "kind")
  const privacyKind = (PRIVACY_KINDS as readonly string[]).includes(kindRaw)
    ? kindRaw
    : ""
  const message = text(form, "message").slice(0, MAX_MESSAGE)
  const name = text(form, "name")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .trim()
  const fieldErrors: ServiceState["fieldErrors"] = {}
  if (kind === "withdraw" && !name) fieldErrors.name = "required"

  if (!email) fieldErrors.email = "required"
  else if (email.length > 254 || !EMAIL.test(email))
    fieldErrors.email = "invalid_email"

  let display_id: number | undefined
  if (kind !== "privacy") {
    if (!displayRaw) fieldErrors.display_id = "required"
    else if (!/^\d{1,10}$/.test(displayRaw))
      fieldErrors.display_id = "invalid_order_number"
    else {
      const n = Number(displayRaw)
      if (n >= 1 && n <= 2_147_483_647) display_id = n
      else fieldErrors.display_id = "invalid_order_number"
    }
  } else if (!privacyKind) {
    fieldErrors.kind = "required"
  }

  return {
    values: {
      display_id: displayRaw,
      email: text(form, "email"),
      reason: kind === "privacy" || kind === "withdraw" ? undefined : reason,
      name: kind === "withdraw" ? text(form, "name") : undefined,
      kind: privacyKind,
      message,
    },
    fieldErrors,
    display_id,
    email,
    reason,
    kind: privacyKind,
    message,
    name: name.slice(0, 200),
  }
}

/** Request body for the backend route of this kind (contract section 15). */
export function buildServiceBody(
  kind: ServiceKind,
  parsed: ParsedService,
  proof: { orderRef?: string; token?: string },
  locale: Locale,
  lines?: { order_line_id: string; quantity: number }[]
): Record<string, unknown> {
  if (kind === "privacy") {
    return {
      kind: parsed.kind,
      email: parsed.email,
      language: locale,
      market: marketCountry[locale],
      ...(parsed.message ? { message: parsed.message } : {}),
      ...(proof.orderRef && proof.token
        ? { order_ref: proof.orderRef, token: proof.token }
        : {}),
    }
  }
  const order = {
    display_id: parsed.display_id,
    email: parsed.email,
    ...(proof.orderRef && proof.token
      ? { order_ref: proof.orderRef, token: proof.token }
      : {}),
  }
  if (kind === "withdraw") {
    // No reason: a withdrawal needs none. Language picks the e-mail copy.
    return {
      order,
      name: parsed.name,
      language: locale,
      ...(lines && lines.length > 0 ? { lines } : {}),
    }
  }
  return kind === "cancel"
    ? { order, reason: parsed.reason, language: locale }
    : {
        order,
        reason_code: parsed.reason,
        // No picker used: the whole order (the backend's default).
        ...(lines && lines.length > 0 ? { lines } : {}),
      }
}

/** Maps a backend answer to the one outcome the customer sees. */
export function outcomeFromResponse(res: {
  ok: boolean
  status: number
  code: string | null
  data?: unknown
}): ServiceOutcome {
  if (res.ok) {
    const d = res.data as { acknowledgement?: unknown } | null | undefined
    return d && d.acknowledgement === "pending"
      ? "received_ack_pending"
      : "received"
  }
  if (res.status === 404) return "not_found"
  if (res.status === 429) return "rate_limited"
  if (res.status === 409 && res.code === "not_cancellable")
    return "not_cancellable"
  if (res.status === 409 && res.code === "return_already_requested")
    return "already_requested"
  if (res.status === 400 && res.code === "invalid_request") return "invalid"
  if (res.status === 400) return "unavailable"
  if (res.status === 409) return "invalid"
  return "unavailable"
}

export function outcomeText(
  kind: ServiceKind,
  outcome: ServiceOutcome,
  t: {
    cancelReceived: string
    returnReceived: string
    withdrawReceived: string
    withdrawReceivedPending: string
    privacyReceived: string
    notFound: string
    notCancellable: string
    alreadyRequested: string
    rateLimited: string
    invalid: string
    unavailable: string
  }
): string {
  switch (outcome) {
    case "received":
      return kind === "cancel"
        ? t.cancelReceived
        : kind === "withdraw"
          ? t.withdrawReceived
          : kind === "return"
            ? t.returnReceived
            : t.privacyReceived
    case "received_ack_pending":
      return kind === "withdraw"
        ? t.withdrawReceivedPending
        : outcomeText(kind, "received", t)
    case "not_found":
      return t.notFound
    case "not_cancellable":
      return t.notCancellable
    case "already_requested":
      return t.alreadyRequested
    case "rate_limited":
      return t.rateLimited
    case "invalid":
      return t.invalid
    default:
      return t.unavailable
  }
}
