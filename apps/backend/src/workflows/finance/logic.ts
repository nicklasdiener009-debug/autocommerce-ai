import {
  FinanceError,
  factsFromOrder,
  discrepancySeverity,
  type MedusaOrderPayments,
} from "../../lib/finance"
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
 * explicit order of another store is refused. Supplier-order facts have no
 * source in wave 1, so that check is reported as not run.
 */
export async function collectReconInput(
  query: GraphQuery,
  ledger: LedgerReads,
  input: ReconcileInput,
  maxOrders: number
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
  return list.map((order_id): ReconOrderFacts => {
    if (channel.has(order_id) && channel.get(order_id) !== input.store_id) {
      // Reached through this store's ledger, but Medusa files it under another store.
      return {
        order_id,
        facts: null,
        facts_reason: "order_store_mismatch",
        supplier_orders: null,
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
      supplier_orders: null,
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
