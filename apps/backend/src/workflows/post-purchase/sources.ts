import { createHash } from "node:crypto"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import type { RiskFacts } from "../../lib/order-ops/risk"
import { PostPurchaseError } from "../../lib/post-purchase/errors"
import type { PaymentFacts } from "../../modules/post-purchase/service"
import {
  createStripeRefundExecutor,
  type StripeRefundExecutor,
} from "../../modules/stripe-checkout/refund"
import { toCents } from "../../modules/stripe-checkout/money"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../../modules/stripe-checkout/client"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"

/**
 * Facts the post-purchase workflows read in the app container
 * (commerce-operations.md 3: module services cannot read Medusa orders or
 * payments). Each source is a port resolved from the container under its
 * key, so integration and tests can bind another one; the defaults read
 * Medusa through Query and call Stripe TEST through the governed method.
 */
type Resolver = { resolve: (key: string) => unknown }

export type OrderPaymentFacts = {
  order_id: string
  /** Store key (contract 2.3): the sales channel until store_profile is on main. */
  store_id: string | null
  currency: string
  status: string | null
  canceled_at: string | null
  market: string | null
  /** Latest delivery evidence Medusa holds; null = unknown. */
  delivered_at: string | null
  /** total_minor: the line total the customer paid (VAT, discounts); null = unreadable or not read. */
  lines: {
    order_line_id: string
    quantity: number
    total_minor?: number | null
  }[]
  /** Shipping the customer paid (VAT included); null = unreadable, undefined = not read. */
  shipping_total_minor?: number | null
  /** Captured payments of the accepted providers (not cancelled). */
  payments: PaymentFacts[]
}

export interface OrderPaymentSource {
  read(order_id: string): Promise<OrderPaymentFacts | null>
}

export interface RiskFactsSource {
  read(
    order_id: string
  ): Promise<{ store_id: string | null; facts: RiskFacts } | null>
}

export const ORDER_PAYMENT_FACTS_KEY = "acPostPurchaseOrderFacts"
export const RISK_FACTS_KEY = "acPostPurchaseRiskFacts"
export const CARD_FINGERPRINT_KEY = "acRiskCardFingerprints"
export const REFUND_EXECUTOR_KEY = "acPostPurchaseRefundExecutor"

function tryResolve<T>(
  container: Resolver,
  key: string,
  ok: (v: unknown) => v is T
): T | null {
  try {
    const v = container.resolve(key)
    return ok(v) ? v : null
  } catch {
    return null
  }
}

const hasFns =
  (...names: string[]) =>
  (v: unknown): v is any =>
    !!v &&
    names.every((n) => typeof (v as Record<string, unknown>)[n] === "function")

export function resolveOrderPayments(container: Resolver): OrderPaymentSource {
  return (
    tryResolve<OrderPaymentSource>(
      container,
      ORDER_PAYMENT_FACTS_KEY,
      hasFns("read")
    ) ?? medusaOrderPayments(container)
  )
}

export function resolveRiskFacts(container: Resolver): RiskFactsSource {
  return (
    tryResolve<RiskFactsSource>(container, RISK_FACTS_KEY, hasFns("read")) ??
    medusaRiskFacts(container)
  )
}

/**
 * The Stripe TEST executor from the environment (it refuses any key that is
 * not `sk_test_`). A container-bound executor is a test seam only: it is
 * used only when NODE_ENV is "test", so nothing registered at runtime can
 * bypass the TEST-key check (IR-W2-07).
 */
export function resolveRefundExecutor(
  container: Resolver,
  env: Record<string, string | undefined> = process.env
): StripeRefundExecutor {
  const bound =
    env.NODE_ENV === "test"
      ? tryResolve<StripeRefundExecutor>(
          container,
          REFUND_EXECUTOR_KEY,
          hasFns("create", "lookup")
        )
      : null
  return bound ?? createStripeRefundExecutor(env)
}

// ----- Medusa readers ---------------------------------------------------------------

function cents(v: unknown): number {
  if (v === null || v === undefined) return 0
  const raw =
    typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  return toCents(raw as never)
}

/** Minor units of a Medusa amount, or null when it is missing or unreadable. */
function optionalCents(v: unknown): number | null {
  if (v === null || v === undefined) return null
  try {
    const n = cents(v)
    return Number.isSafeInteger(n) && n >= 0 ? n : null
  } catch {
    return null
  }
}

const iso = (v: unknown): string | null => {
  if (!v) return null
  const d = new Date(v as string)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Market and country codes are lower-case ISO 3166-1 alpha-2 (lead, IR-W2-07). */
const countryOf = (v: unknown): string | null =>
  typeof v === "string" && /^[a-z]{2}$/i.test(v) ? v.toLowerCase() : null

/**
 * Maps a Medusa order graph to payment facts. Only payments of `providers`
 * with `captured_at` set and not cancelled count. Amounts are EUR cents
 * (the store's only currency, D-020); anything unreadable is refused.
 */
export function toOrderPaymentFacts(
  o: any,
  providers: readonly string[]
): OrderPaymentFacts {
  const currency = String(o?.currency_code ?? "").toLowerCase()
  const payments: PaymentFacts[] = []
  try {
    for (const pc of o?.payment_collections ?? []) {
      for (const p of pc?.payments ?? []) {
        if (
          !providers.includes(p?.provider_id) ||
          !p?.captured_at ||
          p?.canceled_at
        )
          continue
        let captured = 0
        let refunded = 0
        for (const c of p.captures ?? []) captured += cents(c?.amount)
        for (const r of p.refunds ?? []) refunded += cents(r?.amount)
        const pi = p?.data?.payment_intent_id
        payments.push({
          payment_id: String(p.id),
          provider_id: String(p.provider_id),
          provider_payment_ref:
            typeof pi === "string" && /^pi_[A-Za-z0-9_]{1,250}$/.test(pi)
              ? pi
              : null,
          currency: String(p.currency_code ?? currency).toLowerCase(),
          captured_minor: captured,
          provider_refunded_minor: refunded,
        })
      }
    }
  } catch {
    throw new PostPurchaseError(
      "payment_unreadable",
      409,
      "the order's payments could not be read"
    )
  }
  const delivered = (o?.fulfillments ?? [])
    .map((f: any) => iso(f?.delivered_at))
    .filter((d: string | null): d is string => !!d)
    .sort()
  return {
    order_id: String(o.id),
    store_id: o.sales_channel_id ?? null,
    currency,
    status: typeof o.status === "string" ? o.status : null,
    canceled_at: iso(o.canceled_at),
    market: countryOf(o.shipping_address?.country_code),
    delivered_at: delivered.length ? delivered[delivered.length - 1] : null,
    lines: (o.items ?? []).map((i: any) => ({
      order_line_id: String(i.id),
      quantity: Number(i.quantity),
      total_minor: optionalCents(i.total),
    })),
    shipping_total_minor: optionalCents(o.shipping_total),
    payments,
  }
}

type Query = { graph(q: unknown): Promise<{ data: any[] }> }

/** Default order facts: Medusa through Query, Stripe payments only unless told otherwise. */
export function medusaOrderPayments(
  container: Resolver,
  opts: { providers?: readonly string[] } = {}
): OrderPaymentSource {
  const providers = opts.providers ?? [STRIPE_CHECKOUT_PROVIDER_ID]
  return {
    async read(order_id) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
      const { data } = await query.graph({
        entity: "order",
        fields: [
          "id",
          "currency_code",
          "sales_channel_id",
          "status",
          "canceled_at",
          "shipping_address.country_code",
          "items.id",
          "items.quantity",
          "items.total",
          "shipping_total",
          "fulfillments.delivered_at",
          "payment_collections.payments.id",
          "payment_collections.payments.provider_id",
          "payment_collections.payments.currency_code",
          "payment_collections.payments.captured_at",
          "payment_collections.payments.canceled_at",
          "payment_collections.payments.data",
          "payment_collections.payments.captures.amount",
          "payment_collections.payments.refunds.amount",
        ],
        filters: { id: order_id },
      })
      return data[0] ? toOrderPaymentFacts(data[0], providers) : null
    },
  }
}

/**
 * B135-03: reads the card fingerprint Stripe reports for a PaymentIntent
 * (null when unknown). The value is hashed at once and only the hash is
 * stored; no card data is read or kept.
 */
export interface CardFingerprintReader {
  fingerprint(payment_intent_id: string): Promise<string | null>
}

/** One-way hash of a card fingerprint for velocity counting (B135-03). */
export function cardFingerprintHash(fingerprint: string): string {
  return createHash("sha256")
    .update(`ac-risk-card:v1:${fingerprint}`, "utf8")
    .digest("hex")
}

/** Stripe TEST lookup; any failure is "unknown", never a guess. */
export function stripeCardFingerprints(
  env: Record<string, string | undefined> = process.env
): CardFingerprintReader {
  return {
    async fingerprint(payment_intent_id) {
      try {
        const opts = stripeOptionsFromEnv(env)
        if (!opts.apiKey) return null
        const pi: any = await (
          createStripeClient(opts) as any
        ).paymentIntents.retrieve(payment_intent_id, {
          expand: ["latest_charge"],
        })
        const fp = pi?.latest_charge?.payment_method_details?.card?.fingerprint
        return typeof fp === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(fp)
          ? fp
          : null
      } catch {
        return null
      }
    },
  }
}

export function resolveCardFingerprints(
  container: Resolver
): CardFingerprintReader {
  return (
    tryResolve<CardFingerprintReader>(
      container,
      CARD_FINGERPRINT_KEY,
      hasFns("fingerprint")
    ) ?? stripeCardFingerprints()
  )
}

/** Velocity window of the default risk facts reader. */
export const VELOCITY_WINDOW_MS = 24 * 60 * 60 * 1000
/** IR-W2-140 M1: an earlier order counts as customer history only after this age. */
export const ESTABLISHED_ORDER_AGE_MS = 24 * 60 * 60 * 1000
const NOT_HISTORY_STATUSES = new Set(["canceled", "draft"])

/**
 * Default risk facts from Medusa. The buyer's e-mail is used only inside
 * this function to count their recent orders in the same store; it is never
 * returned, stored or logged. Failed payment attempts = payment sessions in status `error`
 * (replaced Stripe sessions are `canceled` and do not count).
 */
export function medusaRiskFacts(container: Resolver): RiskFactsSource {
  return {
    async read(order_id) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
      const { data } = await query.graph({
        entity: "order",
        fields: [
          "id",
          "email",
          "created_at",
          "currency_code",
          "sales_channel_id",
          "total",
          "billing_address.country_code",
          "shipping_address.country_code",
          "payment_collections.payment_sessions.status",
          "payment_collections.payments.provider_id",
          "payment_collections.payments.data",
          "payment_collections.payments.captured_at",
        ],
        filters: { id: order_id },
      })
      const o = data[0]
      if (!o) return null
      // B135-03: card velocity by fingerprint hash (Stripe payments only).
      // Omitted (not evaluated) without a captured Stripe payment; null when
      // Stripe could not tell (unknown).
      let card_fingerprint_hash: string | null | undefined = undefined
      let card_orders_in_window: number | null | undefined = undefined
      const pis: string[] = []
      for (const pc of o.payment_collections ?? [])
        for (const p of pc?.payments ?? []) {
          const pi = p?.data?.payment_intent_id
          if (
            p?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID &&
            p?.captured_at &&
            typeof pi === "string" &&
            /^pi_[A-Za-z0-9_]{1,250}$/.test(pi)
          )
            pis.push(pi)
        }
      // IR-W2-140 L2: several captured Stripe payments = ambiguous card,
      // reported as unknown (info) instead of silently skipping the rule.
      if (pis.length > 1) {
        card_fingerprint_hash = null
        card_orders_in_window = null
      }
      if (pis.length === 1 && o.sales_channel_id && o.created_at) {
        const fp = await resolveCardFingerprints(container).fingerprint(pis[0])
        card_fingerprint_hash = null
        card_orders_in_window = null
        if (fp) {
          card_fingerprint_hash = cardFingerprintHash(fp)
          const others = await (
            container.resolve(POST_PURCHASE_MODULE) as {
              countRecentCardOrders(i: {
                store_id: string
                card_fingerprint_hash: string
                since: Date
                exclude_order_id: string
              }): Promise<number>
            }
          ).countRecentCardOrders({
            store_id: o.sales_channel_id,
            card_fingerprint_hash,
            since: new Date(
              new Date(o.created_at).getTime() - VELOCITY_WINDOW_MS
            ),
            exclude_order_id: o.id,
          })
          card_orders_in_window = others + 1
        }
      }
      let orders_in_window: number | null = null
      if (typeof o.email === "string" && o.email && o.created_at) {
        const created = new Date(o.created_at).getTime()
        const since = new Date(created - VELOCITY_WINDOW_MS)
        const recent = await query.graph({
          entity: "order",
          fields: ["id", "created_at"],
          filters: {
            email: o.email,
            sales_channel_id: o.sales_channel_id,
            created_at: { $gte: since },
          },
        })
        orders_in_window = recent.data.filter(
          (r: any) => new Date(r.created_at).getTime() <= created
        ).length
      }
      // B135-03: earlier orders by the same buyer in the store (0 = new).
      // IR-W2-140 M1: only established orders count as history: placed at
      // least ESTABLISHED_ORDER_AGE_MS before this one and not cancelled or
      // draft, so a cheap order placed minutes earlier does not make a
      // fraudster an existing customer.
      let previous_orders: number | null = null
      if (typeof o.email === "string" && o.email && o.created_at) {
        const cutoff =
          new Date(o.created_at).getTime() - ESTABLISHED_ORDER_AGE_MS
        const earlier = await query.graph({
          entity: "order",
          fields: ["id", "created_at", "status"],
          filters: {
            email: o.email,
            sales_channel_id: o.sales_channel_id,
            created_at: { $lte: new Date(cutoff) },
          },
        })
        previous_orders = earlier.data.filter(
          (r: any) =>
            r.id !== o.id &&
            new Date(r.created_at).getTime() <= cutoff &&
            !NOT_HISTORY_STATUSES.has(String(r.status ?? ""))
        ).length
      }
      let failed: number | null = 0
      for (const pc of o.payment_collections ?? []) {
        for (const s of pc?.payment_sessions ?? []) {
          if (s?.status === "error") failed = (failed ?? 0) + 1
        }
      }
      let total: number
      try {
        total = cents(o.total)
      } catch {
        return null
      }
      return {
        store_id: o.sales_channel_id ?? null,
        facts: {
          order_id: o.id,
          order_total_minor: total,
          currency: String(o.currency_code ?? "").toLowerCase(),
          billing_country: countryOf(o.billing_address?.country_code),
          shipping_country: countryOf(o.shipping_address?.country_code),
          orders_in_window,
          failed_payment_attempts: failed,
          previous_orders,
          ...(card_orders_in_window !== undefined
            ? { card_fingerprint_hash, card_orders_in_window }
            : {}),
        },
      }
    },
  }
}
