import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  COMMERCE_ANALYTICS_MODULE,
  type CommerceAnalyticsModuleService,
} from "../../../modules/commerce-analytics"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../../../modules/stripe-checkout/client"
import {
  assertNoLiveStripeKeys,
  LiveStripeKeyError,
} from "../../../modules/stripe-checkout/guard"
import { formatLog } from "../../log"
import type { SkipCode } from "./map"
import type { EntryStore, OrderSource, RawOrder, StripeReadPort } from "./ports"
import { stripeReader } from "./read-client"
import { syncStripeMeasurement, type SyncResult } from "./sync"

/**
 * Wiring of the Stripe measurement sync to Medusa. Read calls only on
 * Medusa and Stripe; writes go through `commerce_analytics.addEntry` alone.
 */

/** `entered_by` of every entry the sync writes. */
export const STRIPE_SYNC_ACTOR = "system_stripe_sync"
export const STRIPE_SYNC_SOURCE = "stripe_dashboard"

/**
 * Order fields read: lines, tax rates and payments; nothing about the
 * customer. `total` is asked for only because Medusa computes `items.total`
 * when an order total field is requested; without it `items.total` is
 * missing (seen against a real database in measurement-stripe.spec.ts).
 */
export const ORDER_FIELDS = [
  "id",
  "total",
  "sales_channel_id",
  "currency_code",
  "items.id",
  "items.total",
  "items.tax_lines.rate",
  "payment_collections.status",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.data",
]

/** Orders per `query.graph` page. */
export const ORDER_PAGE = 100

type Query = {
  graph(input: Record<string, unknown>): Promise<{ data: any[] }>
}

/**
 * The read-only Stripe port from the environment, or null without a key.
 * Throws `LiveStripeKeyError` when any variable holds a live key.
 */
export function stripeFromEnv(
  env: Record<string, string | undefined>
): StripeReadPort | null {
  assertNoLiveStripeKeys(env)
  const client = createStripeClient(stripeOptionsFromEnv(env))
  return client ? stripeReader(client) : null
}

export function containerOrderSource(container: MedusaContainer): OrderSource {
  const query = () => container.resolve<Query>(ContainerRegistrationKeys.QUERY)
  return {
    async storeIds() {
      const { data } = await query().graph({
        entity: "sales_channel",
        fields: ["id"],
      })
      return data.map((c) => String(c.id))
    },
    async orders(store_id, created_from) {
      const out: RawOrder[] = []
      for (let skip = 0; ; skip += ORDER_PAGE) {
        const { data } = await query().graph({
          entity: "order",
          fields: ORDER_FIELDS,
          filters: {
            sales_channel_id: store_id,
            ...(created_from ? { created_at: { $gte: created_from } } : {}),
          },
          pagination: { skip, take: ORDER_PAGE, order: { created_at: "ASC" } },
        })
        out.push(...data)
        if (data.length < ORDER_PAGE) return out
      }
    },
    async orderForPaymentSession(session_id) {
      const { data: sessions } = await query().graph({
        entity: "payment_session",
        fields: ["payment_collection_id"],
        filters: { id: session_id },
      })
      const collection = sessions[0]?.payment_collection_id
      if (!collection) return null
      const { data: links } = await query().graph({
        entity: "order_payment_collection",
        fields: ["order_id"],
        filters: { payment_collection_id: collection },
      })
      const order_id = links[0]?.order_id
      if (!order_id) return null
      const { data: orders } = await query().graph({
        entity: "order",
        fields: ORDER_FIELDS,
        filters: { id: order_id },
      })
      return orders[0] ?? null
    },
  }
}

export function containerEntryStore(container: MedusaContainer): EntryStore {
  const analytics = () =>
    container.resolve<CommerceAnalyticsModuleService>(COMMERCE_ANALYTICS_MODULE)
  return {
    refundsCheckedUntil: (store_id) =>
      analytics().refundsCheckedUntil(store_id),
    newestForLine: (kind, order_line_id, at) =>
      analytics().entriesAsOf({ kind, order_line_id, at }),
    async addEntry(entry) {
      await analytics().addEntry({
        ...entry,
        source_note_code: STRIPE_SYNC_SOURCE,
        entered_by: STRIPE_SYNC_ACTOR,
      })
    },
  }
}

/** A failure of the whole run as a code; never the message or a value. */
export function failureCode(e: unknown): SkipCode {
  return e instanceof LiveStripeKeyError ? "live_key" : "unknown"
}

/**
 * One sync run for the job and the script. Never throws: a live key or any
 * other failure before the run writes nothing and is logged as a code.
 */
export async function runStripeSync(
  container: MedusaContainer,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<SyncResult | { status: "failed"; code: SkipCode }> {
  const logger = container.resolve<{
    info(m: string): void
    warn(m: string): void
    error(m: string): void
  }>(ContainerRegistrationKeys.LOGGER)
  try {
    return await syncStripeMeasurement(
      {
        stripe: stripeFromEnv(env),
        orders: containerOrderSource(container),
        entries: containerEntryStore(container),
        logger,
      },
      now
    )
  } catch (e) {
    const code = failureCode(e)
    logger.error(formatLog("measurement-stripe", "sync.failed", { code }))
    return { status: "failed", code }
  }
}
