import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  FinanceError,
  PRODUCER_PAYMENT_FIELDS,
  paymentRefEntries,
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
 * subscribers can run any number of times for the same object.
 *
 * A failed entry never throws out of a subscriber: it is logged by code and
 * id only (no amounts, no personal data) and reconciliation reports the gap.
 */
type Resolver = { resolve: (key: string) => unknown }
type Ledger = {
  record(
    input: EntryInput
  ): Promise<{ entry: { id: string }; created: boolean }>
}
type SupplierOrders = {
  getSupplierOrder(id: string, store_id: string): Promise<ProducerSupplierOrder>
}
type Logger = { warn(msg: string): void; info?(msg: string): void }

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
      const code =
        err instanceof FinanceError
          ? err.code
          : ((err as { code?: string })?.code ?? "record_failed")
      out.failed.push({ key: e.idempotency_key, code: String(code) })
    }
  }
}

function report(
  container: Resolver,
  trigger: string,
  subject: string,
  out: ProducerResult
): ProducerResult {
  const log = logger(container)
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
 * completion emits no `payment.captured`) and by the payment triggers.
 */
export async function recordOrderPaymentRefs(
  container: Resolver,
  order_id: string,
  trigger: string,
  now: Date = new Date()
): Promise<ProducerResult> {
  const out = empty()
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as GraphQuery
  const { data } = await query.graph({
    entity: "order",
    fields: PRODUCER_PAYMENT_FIELDS,
    filters: { id: order_id },
  })
  const order = data[0] as ProducerOrder | undefined
  if (!order) return out
  const built = paymentRefEntries(order, now)
  out.skipped.push(...built.skipped)
  const ledger = container.resolve(FINANCE_LEDGER_MODULE) as Ledger
  await recordAll(ledger, built.entries, out)
  return report(container, trigger, order_id, out)
}

/**
 * `payment.captured` / `payment.refunded` carry only the payment id: find
 * the order through the order-payment collection link, then record all of
 * its references. A payment with no order yet (cart not completed) records
 * nothing; `order.placed` picks it up.
 */
export async function recordPaymentRefs(
  container: Resolver,
  payment_id: string,
  trigger: string,
  now: Date = new Date()
): Promise<ProducerResult> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as GraphQuery
  const { data } = await query.graph({
    entity: "payment",
    fields: ["id", "payment_collection.order.id"],
    filters: { id: payment_id },
  })
  const order_id = data[0]?.payment_collection?.order?.id
  if (typeof order_id !== "string" || !order_id) {
    const out = empty()
    out.skipped.push({ ref: payment_id, reason: "no_store" })
    return report(container, trigger, payment_id, out)
  }
  return recordOrderPaymentRefs(container, order_id, trigger, now)
}

/**
 * Records the confirmed supplier cost of an accepted supplier order, read
 * again from the supplier_order module in the event's store.
 */
export async function recordSupplierCost(
  container: Resolver,
  input: { supplier_order_id: string; store_id: string; occurred_at?: string },
  trigger: string,
  now: Date = new Date()
): Promise<ProducerResult> {
  const out = empty()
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
}
