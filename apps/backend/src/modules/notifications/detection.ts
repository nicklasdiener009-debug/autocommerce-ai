import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { formatLog } from "../../lib/log"
import {
  checkoutOutcome,
  checkoutPaidAtMs,
  createCheckoutSessionLookup,
  type CheckoutSessionLookup,
} from "../stripe-checkout/public"
import { AC_NOTIFICATIONS_MODULE } from "."
import { alertUnreconciled } from "./container"
import type AcNotificationsModuleService from "./service"
import { OPS_PAYMENT_UNRECONCILED } from "./templates"

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/**
 * Unreconciled-payment detection (docs/architecture/order-notifications.md
 * section 2), split from container.ts (code review AG7-15). Wiring and
 * payload builders stay in container.ts.
 */

/** Same threshold as the order status route (PAYMENT_UNRECONCILED_MINUTES). */
export function unreconciledThresholdSeconds(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.PAYMENT_UNRECONCILED_MINUTES
  const minutes = raw === undefined || raw === "" ? 10 : Number(raw)
  return Math.max(0, Number.isFinite(minutes) ? minutes : 10) * 60
}

/** Look back this far (Checkout Sessions expire within 24 hours). */
export const DETECTION_WINDOW_SECONDS = 2 * 24 * 3600
/** At most this many Stripe lookups per run. */
export const DETECTION_MAX_LOOKUPS = 50
/** Sessions read per page, and the most pages per run. */
const DETECTION_PAGE = 500
const DETECTION_MAX_PAGES = 10
/**
 * Re-check backoff for a session Stripe showed as not (yet) paid, by number
 * of checks so far: 5, 10, 20, 40, then every 60 minutes (AG7-03).
 */
export const RECHECK_SECONDS = [300, 600, 1200, 2400, 3600]

export function recheckAfterSeconds(checks: number): number {
  const i = Math.min(Math.max(checks, 1), RECHECK_SECONDS.length) - 1
  return RECHECK_SECONDS[i]
}

/**
 * Outcomes that cannot turn into a capture later. "captured" is not listed:
 * it becomes final only once the alert's dispatch row exists (AG7-12), so a
 * failed enqueue is retried on the next run.
 */
const FINAL_OUTCOMES = new Set(["canceled", "failed", "error"])

type StripeLookup = CheckoutSessionLookup

function defaultStripeLookup(): StripeLookup | null {
  return createCheckoutSessionLookup()
}

/**
 * Finds payments captured at Stripe with no Medusa order after
 * PAYMENT_UNRECONCILED_MINUTES and raises one operator alert per payment
 * session. Two cases: Medusa recorded the capture but cart completion failed;
 * or Medusa's session is still pending while Stripe shows it paid (completion
 * failed and was rolled back, or the webhook never arrived). Detection only:
 * read-only Stripe lookups, it never completes a cart or changes payment
 * state (that stays with the webhook and the poller).
 *
 * Fairness (security review S3-06, code review AG7-03): sessions are read
 * oldest first; each Stripe result is remembered in ac_payment_check, so a
 * session Stripe showed expired, failed or not bound is never looked up
 * again, and a still-open one only after its re-check backoff. Within the 50
 * lookups per run, never-checked sessions come first (oldest first), then due
 * re-checks (least recently checked first), so a flood of open sessions
 * cannot hide a new paid one for long.
 */
export async function detectUnreconciledPayments(
  container: MedusaContainer,
  nowMs = Date.now(),
  lookup: StripeLookup | null = defaultStripeLookup(),
  alert: (
    container: MedusaContainer,
    paymentSessionId: string,
    source: string
  ) => Promise<string> = alertUnreconciled
): Promise<string[]> {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const thresholdMs = unreconciledThresholdSeconds() * 1000
  const since = new Date(nowMs - DETECTION_WINDOW_SECONDS * 1000)

  const sessions: any[] = []
  for (let page = 0; page < DETECTION_MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "payment_session",
      fields: [
        "id",
        "data",
        "created_at",
        "payment_collection_id",
        "payment.captured_at",
      ],
      filters: {
        provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
        created_at: { $gte: since },
      },
      // B171-01: a session deleted after Stripe took the payment (a reprice
      // or refresh raced the webhook) is the worst case, paid with no order:
      // it must stay visible here. Deleted sessions Stripe shows expired
      // cost one lookup and are then final.
      withDeleted: true,
      pagination: {
        skip: page * DETECTION_PAGE,
        take: DETECTION_PAGE,
        order: { created_at: "ASC", id: "ASC" },
      },
    })
    sessions.push(...data)
    if (data.length < DETECTION_PAGE) {
      break
    }
    if (page === DETECTION_MAX_PAGES - 1) {
      logger.warn(
        formatLog("notifications", "detection.truncated", {
          sessions: sessions.length,
        })
      )
    }
  }
  if (!sessions.length) {
    return []
  }
  const { data: links } = await query.graph({
    entity: "cart_payment_collection",
    fields: ["cart_id", "payment_collection_id"],
    filters: {
      payment_collection_id: sessions.map((p) => p.payment_collection_id),
    },
  })
  const cartByCollection = new Map(
    links.map((l) => [l.payment_collection_id, l.cart_id])
  )
  const cartIds = [...new Set(links.map((l) => l.cart_id))]
  const { data: orders } = cartIds.length
    ? await query.graph({
        entity: "order_cart",
        fields: ["cart_id"],
        filters: { cart_id: cartIds },
      })
    : { data: [] as any[] }
  const withOrder = new Set(orders.map((o) => o.cart_id))
  const candidates = sessions.filter((ps) => {
    const cartId = cartByCollection.get(ps.payment_collection_id)
    return cartId && !withOrder.has(cartId)
  })
  if (!candidates.length) {
    return []
  }
  const ids = candidates.map((c) => c.id)
  const [done, checks] = await Promise.all([
    store.listNotificationDispatches({
      template: OPS_PAYMENT_UNRECONCILED,
      subject_id: ids,
    }),
    store.listPaymentChecks({ id: ids }),
  ])
  const alreadyAlerted = new Set(done.map((d) => d.subject_id))
  const checkById = new Map(checks.map((c) => [c.id, c]))

  const alerted: string[] = []
  /** Returns false when the alert could not be recorded (store busy). */
  const raise = async (id: string): Promise<boolean> => {
    const r = await alert(container, id, "job")
    if (r === "busy") {
      return false
    }
    if (r !== "duplicate") {
      alerted.push(id)
    }
    return true
  }

  // 1. Captures Medusa recorded: no lookup needed.
  const toLookUp: any[] = []
  for (const ps of candidates) {
    if (alreadyAlerted.has(ps.id)) {
      continue
    }
    const captured = ps.payment?.captured_at
    if (captured) {
      if (nowMs - new Date(captured).getTime() >= thresholdMs) {
        await raise(ps.id)
      }
      continue
    }
    const check = checkById.get(ps.id)
    if (check?.final) {
      continue
    }
    if (
      check &&
      nowMs - new Date(check.checked_at).getTime() <
        recheckAfterSeconds(Number(check.checks ?? 1)) * 1000
    ) {
      continue
    }
    if (typeof ps.data?.checkout_session_id === "string") {
      toLookUp.push(ps)
    }
  }

  // 2. Stripe lookups: never-checked first (oldest first), then due
  // re-checks (least recently checked first).
  const lastChecked = (ps: any) => {
    const c = checkById.get(ps.id)
    return c ? new Date(c.checked_at).getTime() : -1
  }
  toLookUp.sort((a, b) => {
    const ca = lastChecked(a)
    const cb = lastChecked(b)
    if (ca < 0 !== cb < 0) {
      return ca < 0 ? -1 : 1
    }
    if (ca !== cb) {
      return ca - cb
    }
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  })
  if (!lookup) {
    return alerted
  }
  for (const ps of toLookUp.slice(0, DETECTION_MAX_LOOKUPS)) {
    let outcome: string
    let paidAt: number | null = null
    try {
      const cs = await lookup(ps.data.checkout_session_id)
      outcome = checkoutOutcome(cs, {
        session_id: ps.id,
        amount_cents: ps.data?.amount_cents,
      })
      if (outcome === "captured") {
        paidAt = checkoutPaidAtMs(cs)
      }
    } catch {
      continue // Stripe unavailable: try again next run
    }
    if (
      outcome === "captured" &&
      paidAt !== null &&
      nowMs - paidAt < thresholdMs
    ) {
      // Paid, but within the threshold: the webhook may still be on its way.
      await store.recordPaymentCheck(
        ps.id,
        "captured_recent",
        false,
        new Date(nowMs)
      )
      continue
    }
    await store.recordPaymentCheck(
      ps.id,
      outcome,
      FINAL_OUTCOMES.has(outcome),
      new Date(nowMs)
    )
    if (outcome === "captured" && (await raise(ps.id))) {
      // Only now final: the dispatch row exists, so alreadyAlerted stops
      // repeats. If raise was busy, the session stays due for a re-check.
      await store.recordPaymentCheck(ps.id, "captured", true, new Date(nowMs))
    }
  }
  return alerted
}
