import {
  COST_BEARING_STATUSES,
  FinanceError,
  factsFromOrder,
  type AcceptedSupplierOrder,
  discrepancySeverity,
  type MedusaOrderPayments,
  type ProviderRefundFact,
} from "../../lib/finance"
import { refundLedgerSourceRef } from "../../lib/post-purchase/refunds"
import type { ExceptionPort } from "../../lib/ops/exception-port"
import type {
  DiscrepancyRow,
  ReconOrderFacts,
  RunRow,
} from "../../modules/finance-ledger/service"

/**
 * Plain logic of the reconciliation workflow (commerce-operations.md 4.7),
 * kept apart from the workflow wiring so it is unit-tested. Runs in the app
 * container: Medusa payment data is read through Query (read only) and
 * passed into the ledger module as facts. Nothing here writes to Medusa.
 */
export type ReconcileInput = {
  store_id: string
  from: string
  to: string
  /** Extra orders to include (each must belong to the store). */
  order_ids?: string[]
  /** Admin user id (routes) or a system name (jobs). */
  requested_by: string
}

/** The narrow Query surface used here. */
export type GraphQuery = {
  graph(args: {
    entity: string
    fields: string[]
    filters?: Record<string, unknown>
    pagination?: { take?: number; skip?: number }
  }): Promise<{ data: any[] }>
}

export type LedgerReads = {
  orderIdsInPeriod(filter: {
    store_id: string
    from: string
    to: string
  }): Promise<string[]>
  listEntries(filter: {
    store_id: string
    order_id: string
    limit: number
  }): Promise<{ count: number }>
}

/** Reads accepted supplier orders (AG-009-01); absent = check not run. */
export type SupplierOrderReads = {
  listScoped(
    filter: { store_id: string; order_id: string },
    page: { limit: number }
  ): Promise<{
    supplier_orders: { id: string; status: string; currency: string }[]
    count: number
  }>
}

/** Reads succeeded post-purchase refunds (AG-009-03); absent = not read. */
export type RefundReads = {
  listRefunds(filter: {
    store_id: string
    order_id: string
    status: "succeeded"
    limit: number
  }): Promise<
    {
      id: string
      order_id: string
      store_id: string
      status: string
      currency: string
      amount_minor: number
      provider_refund_id: string | null
    }[]
  >
}

/** The post_purchase module's page limit; a full page = check not run for the order. */
export const RECON_MAX_PROVIDER_REFUNDS = 200

/**
 * Succeeded post-purchase refunds of one order as recon facts, or null when
 * the list may be truncated (full page): the refs are then reported, never
 * silently accepted. The ref matches what the refund booked
 * (`refundLedgerSourceRef(provider_refund_id ?? id)`, flows.ts `book`).
 */
export async function providerRefunds(
  reads: RefundReads,
  store_id: string,
  order_id: string
): Promise<ProviderRefundFact[] | null> {
  const rows = await reads.listRefunds({
    store_id,
    order_id,
    status: "succeeded",
    limit: RECON_MAX_PROVIDER_REFUNDS,
  })
  if (rows.length >= RECON_MAX_PROVIDER_REFUNDS) return null
  return rows
    .filter(
      (r) =>
        r.status === "succeeded" &&
        r.store_id === store_id &&
        r.order_id === order_id
    )
    .map((r) => ({
      refund_request_id: r.id,
      source_ref: refundLedgerSourceRef(r.provider_refund_id ?? r.id),
      currency: r.currency,
      amount_minor: r.amount_minor,
    }))
    .sort((a, b) => (a.refund_request_id < b.refund_request_id ? -1 : 1))
}

/** Most supplier orders read per customer order; more = check not run for it. */
export const RECON_MAX_SUPPLIER_ORDERS = 100

/**
 * Supplier orders a confirmed cost must exist for (statuses at or after
 * acceptance), or null when the order has more than one page of supplier
 * orders: the check is then reported as not run for it (summary `partial`)
 * instead of silently using a truncated list.
 */
export async function acceptedSupplierOrders(
  reads: SupplierOrderReads,
  store_id: string,
  order_id: string
): Promise<AcceptedSupplierOrder[] | null> {
  const { supplier_orders, count } = await reads.listScoped(
    { store_id, order_id },
    { limit: RECON_MAX_SUPPLIER_ORDERS }
  )
  if (count > supplier_orders.length) return null
  return supplier_orders
    .filter((so) =>
      (COST_BEARING_STATUSES as readonly string[]).includes(so.status)
    )
    .map((so) => ({ supplier_order_id: so.id, currency: so.currency }))
    .sort((a, b) => (a.supplier_order_id < b.supplier_order_id ? -1 : 1))
}

export const PAYMENT_FIELDS = [
  "id",
  "currency_code",
  "sales_channel_id",
  "payment_collections.payments.currency_code",
  "payment_collections.payments.captures.amount",
  "payment_collections.payments.refunds.id",
  "payment_collections.payments.refunds.amount",
]

/**
 * Which orders a run covers, and their Medusa facts: orders with ledger
 * entries in the period, Medusa orders of the store (sales channel stand-in,
 * contract 2.3) created in the period, and explicitly named orders. An
 * explicit order of another store is refused. Accepted supplier orders come
 * from the supplier_order module when a reader is given (F-03); without one
 * the supplier-cost check is not run.
 */
export async function collectReconInput(
  query: GraphQuery,
  ledger: LedgerReads,
  input: ReconcileInput,
  maxOrders: number,
  supplierOrders?: SupplierOrderReads | null,
  refunds?: RefundReads | null
): Promise<ReconOrderFacts[]> {
  const ids = new Set(
    await ledger.orderIdsInPeriod({
      store_id: input.store_id,
      from: input.from,
      to: input.to,
    })
  )
  const { data: storeOrders } = await query.graph({
    entity: "order",
    fields: ["id"],
    filters: {
      sales_channel_id: input.store_id,
      created_at: { $gte: input.from, $lt: input.to },
    },
    pagination: { take: maxOrders + 1 },
  })
  for (const o of storeOrders) ids.add(o.id)
  const explicit = [...new Set(input.order_ids ?? [])]
  for (const id of explicit) ids.add(id)
  if (ids.size > maxOrders)
    throw new FinanceError(
      "scope_too_large",
      400,
      `more than ${maxOrders} orders; narrow the period`
    )
  const list = [...ids].sort()
  // Which store each order belongs to, first; payments are read only for
  // orders of this store (sales channel stand-in, contract 2.3).
  const { data: owners } = list.length
    ? await query.graph({
        entity: "order",
        fields: ["id", "sales_channel_id"],
        filters: { id: list },
      })
    : { data: [] as any[] }
  const channel = new Map<string, string | null>(
    owners.map((o: any) => [o.id, o.sales_channel_id ?? null])
  )
  for (const id of explicit) {
    if (channel.get(id) === input.store_id) continue
    const { count } = await ledger.listEntries({
      store_id: input.store_id,
      order_id: id,
      limit: 1,
    })
    if (count === 0)
      throw new FinanceError(
        "order_not_in_store",
        404,
        "order not found in this store"
      )
  }
  const mine = list.filter((id) => channel.get(id) === input.store_id)
  const { data } = mine.length
    ? await query.graph({
        entity: "order",
        fields: PAYMENT_FIELDS,
        filters: { id: mine },
      })
    : { data: [] as any[] }
  const byId = new Map<string, MedusaOrderPayments>(
    data.map((o: any) => [o.id, o])
  )
  const accepted = new Map<string, AcceptedSupplierOrder[] | null>()
  if (supplierOrders)
    for (const id of mine)
      accepted.set(
        id,
        await acceptedSupplierOrders(supplierOrders, input.store_id, id)
      )
  const pp = new Map<string, ProviderRefundFact[] | null>()
  if (refunds)
    for (const id of mine)
      pp.set(id, await providerRefunds(refunds, input.store_id, id))
  return list.map((order_id): ReconOrderFacts => {
    if (channel.has(order_id) && channel.get(order_id) !== input.store_id) {
      // Reached through this store's ledger, but Medusa files it under another store.
      return {
        order_id,
        facts: null,
        facts_reason: "order_store_mismatch",
        supplier_orders: null,
        provider_refunds: null,
      }
    }
    const order = byId.get(order_id)
    const result = order
      ? factsFromOrder(order)
      : ({ facts: null, reason: "no_payments" } as const)
    return {
      order_id,
      facts: result.facts,
      facts_reason: result.reason,
      supplier_orders: !supplierOrders
        ? null
        : accepted.has(order_id)
          ? (accepted.get(order_id) as AcceptedSupplierOrder[] | null)
          : [],
      provider_refunds: !refunds
        ? null
        : pp.has(order_id)
          ? (pp.get(order_id) as ProviderRefundFact[] | null)
          : [],
    }
  })
}

/** One `reconciliation_discrepancy` exception per finding, deduped on its key. */
export async function openDiscrepancyExceptions(
  port: ExceptionPort,
  run: RunRow,
  discrepancies: DiscrepancyRow[]
): Promise<
  { discrepancy_id: string; exception_id: string; created: boolean }[]
> {
  const out: {
    discrepancy_id: string
    exception_id: string
    created: boolean
  }[] = []
  for (const d of discrepancies) {
    const r = await port.open({
      kind: "reconciliation_discrepancy",
      severity: discrepancySeverity(d.code),
      store_id: d.store_id,
      order_id: d.order_id,
      subject_type: "reconciliation_discrepancy",
      subject_id: d.id,
      dedupe_key: d.dedupe_key,
      reason_code: d.code,
      evidence: {
        run_id: run.id,
        rule_version: run.rule_version,
        code: d.code,
        ref: d.ref,
        expected_minor: d.expected_minor,
        actual_minor: d.actual_minor,
        currency: d.currency,
      },
      responsible_role: "finance",
      recommended_action: "review_ledger_against_medusa",
      retry_eligible: false,
      approval_required: false,
    })
    out.push({ discrepancy_id: d.id, exception_id: r.id, created: r.created })
  }
  return out
}
