import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  COST_BEARING_STATUSES,
  FinanceError,
  PRODUCER_PAYMENT_FIELDS,
  paymentRefEntries,
  stripeKeyMode,
  supplierCostEntry,
  type EntryInput,
  type ProducerOrder,
  type ProducerSupplierOrder,
  type Skipped,
} from "../../lib/finance"
import { formatLog } from "../../lib/log"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import type { GraphQuery } from "./logic"

/**
 * Ledger producers (commerce-operations.md 4.7, finding F-03), app-container
 * part. They read the facts again from their source (Medusa through Query,
 * the supplier_order module) instead of trusting an event payload, because
 * events are notifications and state is the truth (contract 2.4). Each entry
 * is idempotent per source reference (see lib/finance/producers.ts), so the
 * subscribers and the backfill job can run any number of times for the same
 * object.
 *
 * The record functions never throw: a failed read is a `read_failed` skip
 * and a failed entry a `failed` item, both logged by code and id only (no
 * amounts, no personal data). Reconciliation reports what is still missing
 * and the backfill job (FINANCE_LEDGER_BACKFILL=on) replays it.
 */
type Resolver = { resolve: (key: string) => unknown }
type Ledger = {
  record(
    input: EntryInput
  ): Promise<{ entry: { id: string }; created: boolean }>
}
type SupplierOrders = {
  getSupplierOrder(id: string, store_id: string): Promise<ProducerSupplierOrder>
  listScoped(
    filter: { store_id: string; order_id: string },
    page: { limit: number }
  ): Promise<{ supplier_orders: ProducerSupplierOrder[]; count: number }>
}
type Logger = { warn(msg: string): void }
type Env = Record<string, string | undefined>

export type ProducerOptions = { now?: Date; env?: Env }

export type ProducerResult = {
  created: string[]
  existing: string[]
  failed: { key: string; code: string }[]
  skipped: Skipped[]
}

const empty = (): ProducerResult => ({
  created: [],
  existing: [],
  failed: [],
  skipped: [],
})

const codeOf = (err: unknown): string => {
  if (err instanceof FinanceError) return err.code
  const e = err as { code?: unknown; type?: unknown } | null | undefined
  return String(e?.code ?? e?.type ?? "unknown")
}

function logger(container: Resolver): Logger | null {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return null
  }
}

async function recordAll(
  ledger: Ledger,
  entries: EntryInput[],
  out: ProducerResult
): Promise<void> {
  for (const e of entries) {
    try {
      const r = await ledger.record(e)
      ;(r.created ? out.created : out.existing).push(e.idempotency_key)
    } catch (err) {
      out.failed.push({ key: e.idempotency_key, code: codeOf(err) })
    }
  }
}

function report(
  container: Resolver,
  trigger: string,
  subject: string,
  out: ProducerResult,
  read_error?: string
): ProducerResult {
  const log = logger(container)
  if (read_error !== undefined)
    log?.warn(
      formatLog("finance_ledger", "producer.read_failed", {
        trigger,
        subject,
        code: read_error,
      })
    )
  for (const f of out.failed)
    log?.warn(
      formatLog("finance_ledger", "producer.record_failed", {
        trigger,
        subject,
        code: f.code,
        key: f.key,
      })
    )
  for (const s of out.skipped)
    if (s.reason !== "read_failed")
      log?.warn(
        formatLog("finance_ledger", "producer.skipped", {
          trigger,
          subject,
          reason: s.reason,
          ref: s.ref,
        })
      )
  return out
}

/**
 * Records capture and refund references for every payment of one order.
 * Used by the `order.placed` trigger (a payment captured during cart
 * completion emits no `payment.captured`), the payment triggers and the
 * backfill job.
 */
export async function recordOrderPaymentRefs(
  container: Resolver,
  order_id: string,
  trigger: string,
  opts: ProducerOptions = {}
): Promise<ProducerResult> {
  const out = empty()
  try {
    const query = container.resolve(
      ContainerRegistrationKeys.QUERY
    ) as GraphQuery
    const { data } = await query.graph({
      entity: "order",
      fields: PRODUCER_PAYMENT_FIELDS,
      filters: { id: order_id },
    })
    const order = data[0] as ProducerOrder | undefined
    if (!order) {
      out.skipped.push({ ref: order_id, reason: "no_order" })
      return report(container, trigger, order_id, out)
    }
    const built = paymentRefEntries(
      order,
      opts.now ?? new Date(),
      stripeKeyMode(opts.env ?? process.env)
    )
    out.skipped.push(...built.skipped)
    const ledger = container.resolve(FINANCE_LEDGER_MODULE) as Ledger
    await recordAll(ledger, built.entries, out)
    return report(container, trigger, order_id, out)
  } catch (err) {
    out.skipped.push({ ref: order_id, reason: "read_failed" })
    return report(container, trigger, order_id, out, codeOf(err))
  }
}

/**
 * `payment.captured` / `payment.refunded` carry only the payment id: find
 * the order through the order-payment collection link, then record all of
 * its references. A payment with no order yet (cart not completed) records
 * nothing (`no_order`); `order.placed` picks it up.
 */
export async function recordPaymentRefs(
  container: Resolver,
  payment_id: string,
  trigger: string,
  opts: ProducerOptions = {}
): Promise<ProducerResult> {
  let order_id: unknown
  try {
    const query = container.resolve(
      ContainerRegistrationKeys.QUERY
    ) as GraphQuery
    const { data } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection.order.id"],
      filters: { id: payment_id },
    })
    order_id = data[0]?.payment_collection?.order?.id
  } catch (err) {
    const out = empty()
    out.skipped.push({ ref: payment_id, reason: "read_failed" })
    return report(container, trigger, payment_id, out, codeOf(err))
  }
  if (typeof order_id !== "string" || !order_id) {
    const out = empty()
    out.skipped.push({ ref: payment_id, reason: "no_order" })
    return report(container, trigger, payment_id, out)
  }
  return recordOrderPaymentRefs(container, order_id, trigger, opts)
}

/**
 * Records the confirmed supplier cost of an accepted supplier order, read
 * again from the supplier_order module in the given store.
 */
export async function recordSupplierCost(
  container: Resolver,
  input: { supplier_order_id: string; store_id: string; occurred_at?: string },
  trigger: string,
  opts: ProducerOptions = {}
): Promise<ProducerResult> {
  const out = empty()
  const now = opts.now ?? new Date()
  try {
    const orders = container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrders
    const so = await orders.getSupplierOrder(
      input.supplier_order_id,
      input.store_id
    )
    const at = input.occurred_at ? new Date(input.occurred_at) : now
    const built = supplierCostEntry(so, Number.isNaN(at.getTime()) ? now : at)
    if ("skipped" in built) out.skipped.push(built.skipped)
    else {
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as Ledger
      await recordAll(ledger, [built.entry], out)
    }
    return report(container, trigger, input.supplier_order_id, out)
  } catch (err) {
    out.skipped.push({ ref: input.supplier_order_id, reason: "read_failed" })
    return report(container, trigger, input.supplier_order_id, out, codeOf(err))
  }
}

/** Most orders one backfill run covers; more are logged as `backfill.capped`. */
export const BACKFILL_MAX_ORDERS = 500
/** Most supplier orders read per customer order. */
export const BACKFILL_MAX_SUPPLIER_ORDERS = 100
export const BACKFILL_TRIGGER = "backfill"

export type BackfillResult = {
  orders: number
  created: number
  existing: number
  failed: number
  skipped: number
}

/**
 * Replays the producers for orders created since `since` (IR-W2-24 F2):
 * capture and refund references of every order, and the supplier cost of
 * each of its supplier orders at or after acceptance with a confirmed cost.
 * Every write is idempotent, so a run that finds nothing missing creates
 * nothing. Covers at most BACKFILL_MAX_ORDERS orders, newest first; a larger
 * window is logged as capped (narrow FINANCE_LEDGER_BACKFILL_DAYS).
 */
export async function backfillLedgerRefs(
  container: Resolver,
  input: { since: Date },
  opts: ProducerOptions = {}
): Promise<BackfillResult> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as GraphQuery
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "sales_channel_id"],
    filters: { created_at: { $gte: input.since.toISOString() } },
    pagination: { take: BACKFILL_MAX_ORDERS + 1 },
  })
  if (data.length > BACKFILL_MAX_ORDERS)
    logger(container)?.warn(
      formatLog("finance_ledger", "backfill.capped", {
        max_orders: BACKFILL_MAX_ORDERS,
      })
    )
  let supplierOrders: SupplierOrders | null
  try {
    supplierOrders = container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrders
  } catch {
    supplierOrders = null
  }
  const total: BackfillResult = {
    orders: 0,
    created: 0,
    existing: 0,
    failed: 0,
    skipped: 0,
  }
  const add = (r: ProducerResult) => {
    total.created += r.created.length
    total.existing += r.existing.length
    total.failed += r.failed.length
    total.skipped += r.skipped.length
  }
  for (const o of data.slice(0, BACKFILL_MAX_ORDERS)) {
    total.orders++
    add(await recordOrderPaymentRefs(container, o.id, BACKFILL_TRIGGER, opts))
    const store_id = o.sales_channel_id
    if (!supplierOrders || typeof store_id !== "string" || !store_id) continue
    let list: ProducerSupplierOrder[]
    try {
      list = (
        await supplierOrders.listScoped(
          { store_id, order_id: o.id },
          { limit: BACKFILL_MAX_SUPPLIER_ORDERS }
        )
      ).supplier_orders
    } catch (err) {
      total.skipped++
      report(container, BACKFILL_TRIGGER, o.id, empty(), codeOf(err))
      continue
    }
    for (const so of list)
      if (
        (COST_BEARING_STATUSES as readonly string[]).includes(so.status) &&
        so.confirmed_cost_minor !== null
      )
        add(
          await recordSupplierCost(
            container,
            { supplier_order_id: so.id, store_id },
            BACKFILL_TRIGGER,
            opts
          )
        )
  }
  return total
}
