import { isLocale, type Locale } from "@/i18n/config"
import { isValidOrderRef } from "./cookies"
import { BackendUnavailableError, storeFetch } from "./medusa/client"

// Customer cancel and return requests from the order page (AG-016-05). The
// storefront only forwards them to the self-service routes (contract 15); the
// order proof is the order's display id, the e-mail the customer types and the
// reference with the token of this browser's order cookie. Nothing is cancelled
// or refunded here: an admin decides.

export const REQUEST_KINDS = ["cancel", "return"] as const
export type RequestKind = (typeof REQUEST_KINDS)[number]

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

export const REASONS = { cancel: CANCEL_REASONS, return: RETURN_REASONS }

export type RequestState =
  | "cancellation_requested"
  | "received"
  | "under_review"
  | "not_found"
  | "not_cancellable"
  | "return_already_requested"
  | "return_not_possible"
  | "rate_limited"
  | "unavailable"
  | "invalid"

export const REQUEST_STATES: readonly RequestState[] = [
  "cancellation_requested",
  "received",
  "under_review",
  "not_found",
  "not_cancellable",
  "return_already_requested",
  "return_not_possible",
  "rate_limited",
  "unavailable",
  "invalid",
]

export const SUCCESS_STATES: readonly RequestState[] = [
  "cancellation_requested",
  "received",
  "under_review",
]

export function readKind(value: unknown): RequestKind | null {
  return (REQUEST_KINDS as readonly unknown[]).includes(value)
    ? (value as RequestKind)
    : null
}

export function readRequestState(value: unknown): RequestState | null {
  return (REQUEST_STATES as readonly unknown[]).includes(value)
    ? (value as RequestState)
    : null
}

const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[a-z]{2,63}$/i

export type RequestInput = {
  kind: RequestKind
  locale: Locale
  ref: string
  token: string
  displayId: number | string
  email: string
  reason: string
}

/** Shape check of the form values; null when anything is off. */
export function readRequestForm(form: { get(name: string): unknown }): {
  kind: RequestKind
  locale: Locale
  ref: string
  email: string
  reason: string
} | null {
  const kind = readKind(form.get("kind"))
  const locale = form.get("locale")
  const ref = form.get("ref")
  const email = String(form.get("email") ?? "").trim()
  const reason = form.get("reason")
  if (!kind || !isLocale(locale) || !isValidOrderRef(ref)) return null
  if (!EMAIL.test(email) || email.length > 254) return null
  if (!(REASONS[kind] as readonly unknown[]).includes(reason)) return null
  return { kind, locale, ref, email, reason: reason as string }
}

export async function submitOrderRequest(
  input: RequestInput
): Promise<RequestState> {
  const display_id = Number(input.displayId)
  if (!Number.isInteger(display_id) || display_id < 1) return "invalid"
  const order = {
    display_id,
    email: input.email,
    order_ref: input.ref,
    token: input.token,
  }
  const body =
    input.kind === "cancel"
      ? { order, reason: input.reason, language: input.locale }
      : { order, reason_code: input.reason }
  try {
    const res = await storeFetch<{ status?: string }>(
      `/store/ac/self-service/${input.kind}-request`,
      { method: "POST", body, locale: input.locale }
    )
    if (res.status === 202) {
      const s = res.data?.status
      return s === "cancellation_requested" ||
        s === "under_review" ||
        s === "received"
        ? s
        : "received"
    }
    if (res.status === 404) return "not_found"
    if (res.status === 429) return "rate_limited"
    if (res.status === 409) {
      const code = res.code
      // Order lock held by a concurrent request: retry later (B120-07).
      if (code === "order_busy") return "unavailable"
      return code === "not_cancellable" || code === "return_already_requested"
        ? code
        : "return_not_possible"
    }
    return res.status === 400 ? "invalid" : "unavailable"
  } catch (error) {
    if (error instanceof BackendUnavailableError) return "unavailable"
    throw error
  }
}
