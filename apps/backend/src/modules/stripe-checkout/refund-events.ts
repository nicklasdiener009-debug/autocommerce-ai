import { z } from "@medusajs/framework/zod"

/**
 * B134-09: Stripe refund events (B132-02 open M). A refund Stripe accepted
 * can fail later at the bank (closed account): Stripe then sends
 * `refund.failed`, and `refund.updated` / `charge.refund.updated` with the
 * refund's status `failed` (or `canceled` for a refund that needed action).
 * Pure parsing, no I/O, so every branch is unit-tested.
 */
export const REFUND_EVENT_TYPES = [
  "refund.failed",
  "refund.updated",
  "charge.refund.updated",
] as const

const refundObject = z.object({
  id: z.string().regex(/^re_[A-Za-z0-9_]{1,250}$/),
  object: z.literal("refund"),
  amount: z.number().int().nonnegative(),
  currency: z.string().regex(/^[a-z]{3}$/),
  status: z.string(),
  failure_reason: z.string().max(100).nullable().optional(),
  metadata: z.record(z.string(), z.string()).nullable().optional(),
})

const REQUEST_ID = /^pprfd_[A-Za-z0-9]{1,64}$/
const ATTEMPT = /^[1-9][0-9]{0,3}$/

export type ProviderRefundFailure = {
  id: string
  status: "failed" | "canceled"
  amount_minor: number
  currency: string
  /** From the refund's metadata (`ac_refund_request_id`), when it is ours. */
  refund_request_id: string | null
  attempt: number | null
  failure_reason: string | null
}

/**
 * `undefined`: not a refund event (the caller goes on as before).
 * `null`: a refund event that reports no failure, or an unusable object
 * (acknowledged, nothing to do).
 * Otherwise the failed refund.
 */
export function refundFailureFromEvent(event: {
  type?: unknown
  data?: { object?: unknown }
}): ProviderRefundFailure | null | undefined {
  if (!(REFUND_EVENT_TYPES as readonly unknown[]).includes(event.type)) {
    return undefined
  }
  const parsed = refundObject.safeParse(event.data?.object)
  if (!parsed.success) return null
  const r = parsed.data
  if (r.status !== "failed" && r.status !== "canceled") return null
  const md = r.metadata ?? {}
  const requestId =
    typeof md.ac_refund_request_id === "string" &&
    REQUEST_ID.test(md.ac_refund_request_id)
      ? md.ac_refund_request_id
      : null
  const attempt =
    typeof md.ac_refund_attempt === "string" &&
    ATTEMPT.test(md.ac_refund_attempt)
      ? Number(md.ac_refund_attempt)
      : null
  return {
    id: r.id,
    status: r.status,
    amount_minor: r.amount,
    currency: r.currency,
    refund_request_id: requestId,
    attempt,
    failure_reason:
      typeof r.failure_reason === "string" &&
      /^[a-z_]{1,64}$/.test(r.failure_reason)
        ? r.failure_reason
        : null,
  }
}
