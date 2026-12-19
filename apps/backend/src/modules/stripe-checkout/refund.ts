import { z } from "@medusajs/framework/zod"
import type Stripe from "stripe"
import type { Authorization } from "../../lib/ops/governance-port"
import type {
  ProviderLookup,
  ProviderOutcome,
  ProviderRefund,
} from "../../lib/post-purchase/refunds"
import { createStripeClient, stripeOptionsFromEnv } from "./client"
import { STRIPE_LIVE_KEY_ENV } from "./guard"

/**
 * The one governed Stripe write of the post-purchase package
 * (commerce-operations.md 4.8 and 6.1; brief AG-009-03 item 4).
 *
 * - Stripe TEST mode only (D-020): refuses unless the configured secret is a
 *   `sk_test_` key, before any request.
 * - Acts only with an `allow` Authorization (defence in depth; the gate is
 *   the governed call in the workflow).
 * - Sends the refund request's per-attempt idempotency key, so a network
 *   retry (including Stripe's own) can never create a second refund.
 * - Never infers success: it returns Stripe's refund object state, validated;
 *   any answer that is not a definite Stripe refusal is `unknown`, to be
 *   reconciled by `lookup`, never re-sent blindly.
 * - Never logs or returns customer data.
 */
export type StripeRefundRequest = {
  /** The Stripe PaymentIntent of the captured Medusa payment. */
  payment_intent_id: string
  amount_minor: number
  currency: string
  /** Per attempt, from refundProviderKey(). */
  idempotency_key: string
  refund_request_id: string
  attempt: number
}

export interface StripeRefundExecutor {
  create(
    req: StripeRefundRequest,
    authorization: Authorization
  ): Promise<ProviderOutcome>
  lookup(ref: {
    payment_intent_id: string
    idempotency_key: string
  }): Promise<ProviderLookup>
}

/**
 * Errors after which Stripe has created nothing (it answered with a refusal).
 * A rate limit is not one: the client retries a timed-out POST with the same
 * idempotency key, so a 429 on that retry says nothing about the first try,
 * which may have created the refund (IR-W2-07 M1). It is `unknown`, settled by
 * lookup. The flow also looks up every earlier attempt before an admin retry,
 * which covers a refusal seen on a retried try of the other classes.
 */
const DEFINITE_REFUSALS = new Set([
  "StripeInvalidRequestError",
  "StripeCardError",
  "StripeAuthenticationError",
  "StripePermissionError",
])

const refundSchema = z.object({
  id: z.string().regex(/^re_[A-Za-z0-9_]{1,250}$/),
  object: z.literal("refund"),
  amount: z.number().int().nonnegative(),
  currency: z.string().regex(/^[a-z]{3}$/),
  status: z.enum([
    "pending",
    "requires_action",
    "succeeded",
    "failed",
    "canceled",
  ]),
  payment_intent: z
    .union([z.string(), z.object({ id: z.string() }).passthrough()])
    .nullable()
    .optional(),
  metadata: z.record(z.string(), z.string()).nullable().optional(),
})

/**
 * Per-try timeout of the refund call. With the client's 2 network retries
 * the call ends in about 70 s at worst, far inside the reconcile settle
 * window (lib/post-purchase/refunds.ts MIN_RECONCILE_SETTLE_MS).
 */
export const REFUND_TIMEOUT_MS = 20_000

const PI = /^pi_[A-Za-z0-9_]{1,250}$/
const KEY = /^ac-refund:[A-Za-z0-9_-]{1,128}:a[1-9][0-9]{0,3}$/

export class StripeRefundRefused extends Error {
  constructor(
    readonly code:
      | "stripe_not_configured"
      | "stripe_key_not_test"
      | "not_authorised"
      | "invalid_request"
  ) {
    super(`stripe refund refused: ${code}`)
    this.name = "StripeRefundRefused"
  }
}

/** Validated refund for the expected PaymentIntent, or null when Stripe's answer is unusable. */
function toProviderRefund(
  raw: unknown,
  payment_intent_id: string
): ProviderRefund | null {
  const r = refundSchema.safeParse(raw)
  if (!r.success) return null
  const pi = r.data.payment_intent
  const piId = typeof pi === "string" ? pi : (pi?.id ?? null)
  if (piId !== payment_intent_id) return null
  return {
    id: r.data.id,
    status: r.data.status,
    amount_minor: r.data.amount,
    currency: r.data.currency,
  }
}

type RefundsApi = Pick<Stripe["refunds"], "create" | "list">

/**
 * Builds the executor from the environment (STRIPE_TEST_SECRET_KEY). Tests
 * pass `refunds` to replace the Stripe client; the key check still runs.
 */
export function createStripeRefundExecutor(
  env: Record<string, string | undefined>,
  deps: { refunds?: RefundsApi } = {}
): StripeRefundExecutor {
  const key = (env.STRIPE_TEST_SECRET_KEY ?? "").trim()

  const api = (): RefundsApi => {
    if (!key) throw new StripeRefundRefused("stripe_not_configured")
    // Stricter than the start-up guard: only a full TEST secret key refunds.
    if (!key.startsWith("sk_test_"))
      throw new StripeRefundRefused("stripe_key_not_test")
    // IR-W2-133 M1: the provider charges with STRIPE_LIVE_SECRET_KEY when it
    // is set (activeStripeKey), so a refund checked against the test variable
    // could otherwise run on the live key. Refunds stay TEST-only: refuse.
    if ((env[STRIPE_LIVE_KEY_ENV] ?? "").trim())
      throw new StripeRefundRefused("stripe_key_not_test")
    if (deps.refunds) return deps.refunds
    // Built with the key checked above, never the active provider key.
    return (
      createStripeClient({
        ...stripeOptionsFromEnv(env),
        apiKey: key,
      }) as Stripe
    ).refunds
  }

  return {
    async create(req, authorization) {
      if (authorization?.decision !== "allow")
        throw new StripeRefundRefused("not_authorised")
      if (
        !PI.test(req.payment_intent_id) ||
        !KEY.test(req.idempotency_key) ||
        !Number.isSafeInteger(req.amount_minor) ||
        req.amount_minor <= 0 ||
        req.currency !== "eur"
      )
        throw new StripeRefundRefused("invalid_request")
      const refunds = api()
      let raw: unknown
      try {
        raw = await refunds.create(
          {
            payment_intent: req.payment_intent_id,
            amount: req.amount_minor,
            metadata: {
              ac_refund_request_id: req.refund_request_id,
              ac_refund_attempt: String(req.attempt),
              ac_refund_key: req.idempotency_key,
            },
          },
          {
            idempotencyKey: req.idempotency_key,
            timeout: REFUND_TIMEOUT_MS,
          }
        )
      } catch (e) {
        const type = (e as { type?: unknown } | null)?.type
        if (typeof type === "string" && DEFINITE_REFUSALS.has(type)) {
          const code = (e as { code?: unknown }).code
          return {
            kind: "rejected",
            code:
              typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code)
                ? `stripe_${code}`
                : "stripe_refused",
          }
        }
        return {
          kind: "unknown",
          code:
            type === "StripeRateLimitError"
              ? "stripe_rate_limited"
              : "stripe_no_answer",
        }
      }
      const refund = toProviderRefund(raw, req.payment_intent_id)
      return refund
        ? { kind: "refund", refund }
        : { kind: "unknown", code: "stripe_invalid_response" }
    },

    async lookup(ref) {
      if (!PI.test(ref.payment_intent_id) || !KEY.test(ref.idempotency_key))
        throw new StripeRefundRefused("invalid_request")
      const refunds = api()
      let starting_after: string | undefined
      try {
        for (let page = 0; page < 10; page++) {
          const res = (await refunds.list({
            payment_intent: ref.payment_intent_id,
            limit: 100,
            ...(starting_after ? { starting_after } : {}),
          })) as { data?: unknown[]; has_more?: boolean }
          const data = Array.isArray(res?.data) ? res.data : null
          if (!data) return { kind: "unknown", code: "stripe_invalid_response" }
          for (const raw of data) {
            const meta = (raw as { metadata?: Record<string, unknown> } | null)
              ?.metadata
            if (meta?.ac_refund_key !== ref.idempotency_key) continue
            const refund = toProviderRefund(raw, ref.payment_intent_id)
            return refund
              ? { kind: "found", refund }
              : { kind: "unknown", code: "stripe_invalid_response" }
          }
          if (!res.has_more || data.length === 0) return { kind: "absent" }
          const last = data[data.length - 1] as { id?: unknown }
          if (typeof last?.id !== "string")
            return { kind: "unknown", code: "stripe_invalid_response" }
          starting_after = last.id
        }
        return { kind: "unknown", code: "stripe_too_many_refunds" }
      } catch {
        return { kind: "unknown", code: "stripe_no_answer" }
      }
    },
  }
}
