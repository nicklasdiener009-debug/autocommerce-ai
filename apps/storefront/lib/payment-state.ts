// Return-page state machine (contract section 7). Payment truth comes only
// from the backend status route; the Stripe success URL proves nothing.
import type { CheckoutStatusResponse } from "./medusa/types"

export const POLL_INTERVAL_MS = 2_000
export const POLL_MAX_MS = 60_000

export type PaymentView =
  | "pending"
  | "paid"
  | "failed"
  | "expired"
  | "canceled"
  | "needs_attention"
  | "no_access"

/** Server side: what to show for a status response (null = no token or 404). */
export function paymentView(
  status: CheckoutStatusResponse | null
): PaymentView {
  if (!status) return "no_access"
  switch (status.state) {
    case "paid":
      return status.order ? "paid" : "pending"
    case "pending":
    case "failed":
    case "expired":
    case "canceled":
    case "needs_attention":
      return status.state
    default:
      return "no_access"
  }
}

export type PollPhase = "polling" | "stalled"

/** Client side: keep refreshing every 2 s for at most 60 s, then stop. */
export function pollPhase(elapsedMs: number): PollPhase {
  return elapsedMs < POLL_MAX_MS ? "polling" : "stalled"
}

export function shouldScheduleRefresh(
  view: PaymentView,
  elapsedMs: number
): boolean {
  return (
    view === "pending" && pollPhase(elapsedMs + POLL_INTERVAL_MS) === "polling"
  )
}
