import { monitoringReport } from "../../lib/monitoring/load"
import { containerMonitoringPorts } from "../../lib/monitoring/medusa"
import type { MetricKey, StateSource } from "../../lib/commerce-ceo/types"

/**
 * Business state readers for the other areas of section 40 (P011-08,
 * IR-W2-255): stores, markets, products, suppliers, inventory, revenue,
 * costs, refunds, profitability, marketing, system health, budgets,
 * approvals, risks and objectives. Same rules as `sources.ts`: read only,
 * through the authoritative module's own list methods, counts only (no
 * customer data, no free text), store scoped, and a source that fails is
 * `unavailable`, never zero. Money is never added up across currencies:
 * revenue, costs and refunds report entry counts, profitability reports
 * counts of orders.
 *
 * The supplier registry is shared by every store (it has no store column),
 * so the `suppliers` counts are the same for each store.
 */
type Container = { resolve: (key: string) => unknown }
type Counts = Partial<Record<MetricKey, number>>
export type AreaReader = (
  container: Container,
  store_id: string,
  now: Date
) => Promise<Counts>

const DAY = 24 * 60 * 60 * 1000
/** Rows read in one list call; reaching it makes the source unavailable. */
export const AREA_SCAN_MAX = 200
/** Orders measured for profitability in one read. */
export const PROFIT_ORDERS_MAX = 200

class NotInstalled extends Error {
  /** Read by readBusinessState as the unavailable reason. */
  reason = "source_not_installed"
}

function limitReached(what: string): never {
  throw Object.assign(new RangeError(`${what} scan limit`), {
    reason: "scan_limit",
  })
}

function svc<T>(container: Container, key: string): T {
  try {
    const s = container.resolve(key)
    if (!s) throw new NotInstalled(key)
    return s as T
  } catch {
    throw new NotInstalled(key)
  }
}

async function profileOf(container: Container, store_id: string) {
  const launch = svc<{
    getStore(id: string): Promise<{
      sales_channel_id: string
      publication_enabled: boolean
      restart_required: boolean
    }>
  }>(container, "store_launch")
  try {
    return await launch.getStore(store_id)
  } catch {
    throw Object.assign(new Error("store not resolved"), {
      reason: "store_not_resolved",
    })
  }
}

type Finding = { code: string; severity: string }

const findingsMemo = new WeakMap<object, Map<string, Promise<Finding[]>>>()

/**
 * Monitoring findings of one store (stale stock and cost, setup, health).
 * Read once per container, store and read time: inventory, costs and
 * system health share one pass. A failure is not kept.
 */
export function storeFindings(
  container: Container,
  store_id: string,
  now: Date
): Promise<Finding[]> {
  let byKey = findingsMemo.get(container)
  if (!byKey) findingsMemo.set(container, (byKey = new Map()))
  const key = `${store_id}|${now.getTime()}`
  const hit = byKey.get(key)
  if (hit) return hit
  const p = monitoringReport(containerMonitoringPorts(container as never), {
    store_id,
  }).then((r) => r.findings)
  byKey.set(key, p)
  p.catch(() => byKey!.delete(key))
  return p
}

const n = (v: unknown): number => {
  const x = Number(v)
  if (!Number.isSafeInteger(x) || x < 0)
    throw Object.assign(new TypeError("bad count"), { reason: "source_error" })
  return x
}

type LedgerList = (f: Record<string, unknown>) => Promise<{ count: number }>

async function ledgerCount(
  container: Container,
  store_id: string,
  now: Date,
  kind: string
): Promise<number> {
  const ledger = svc<{ listEntries: LedgerList }>(container, "finance_ledger")
  const r = await ledger.listEntries({
    store_id,
    kind,
    from: new Date(now.getTime() - 7 * DAY),
    limit: 1,
  })
  return n(r.count)
}

const CAMPAIGN_ATTENTION = [
  "failed",
  "reconciliation_required",
  "submission_pending",
] as const

export const AREA_READERS: Partial<Record<StateSource, AreaReader>> = {
  async stores(container, store_id) {
    const p = await profileOf(container, store_id)
    return {
      "stores.publication_enabled": p.publication_enabled ? 1 : 0,
      "stores.restart_required": p.restart_required ? 1 : 0,
    }
  },

  async markets(container, store_id) {
    const reg = svc<{
      listLocalisation: (
        id: string,
        f: Record<string, unknown>
      ) => Promise<{ count: number }>
    }>(container, "store_registry")
    const by = async (status: string) =>
      n((await reg.listLocalisation(store_id, { status, limit: 1 })).count)
    return {
      "markets.localisation_missing_count": await by("missing"),
      "markets.localisation_machine_draft_count": await by("machine_draft"),
    }
  },

  async products(container, store_id) {
    const p = await profileOf(container, store_id)
    const ports = containerMonitoringPorts(container as never)
    const rows = await ports.channelProducts(p.sales_channel_id)
    if (rows.length >= 5_000) limitReached("products")
    const published = rows.filter((r) => r.status === "published").length
    return {
      "products.published_count": published,
      "products.unpublished_count": rows.length - published,
    }
  },

  async suppliers(container) {
    const sup = svc<{
      listSuppliers: (f: unknown) => Promise<{ status: string }[]>
    }>(container, "supplier")
    const rows = await sup.listSuppliers({})
    if (rows.length >= 1_000) limitReached("suppliers")
    const active = rows.filter((r) => r.status === "active").length
    return {
      "suppliers.active_count": active,
      "suppliers.not_active_count": rows.length - active,
    }
  },

  async inventory(container, store_id, now) {
    const f = await storeFindings(container, store_id, now)
    return {
      "inventory.stale_stock_findings": f.filter(
        (x) => x.code === "stock_stale"
      ).length,
    }
  },

  async revenue(container, store_id, now) {
    return {
      "revenue.capture_entries_7d": await ledgerCount(
        container,
        store_id,
        now,
        "customer_capture_ref"
      ),
    }
  },

  async costs(container, store_id, now) {
    const supplier_cost = await ledgerCount(
      container,
      store_id,
      now,
      "supplier_cost"
    )
    const f = await storeFindings(container, store_id, now)
    return {
      "costs.supplier_cost_entries_7d": supplier_cost,
      "costs.stale_cost_findings": f.filter((x) => x.code === "cost_stale")
        .length,
    }
  },

  async refunds(container, store_id, now) {
    return {
      "refunds.customer_refund_entries_7d": await ledgerCount(
        container,
        store_id,
        now,
        "customer_refund_ref"
      ),
      "refunds.supplier_refund_entries_7d": await ledgerCount(
        container,
        store_id,
        now,
        "supplier_refund"
      ),
      "refunds.chargeback_entries_7d": await ledgerCount(
        container,
        store_id,
        now,
        "chargeback"
      ),
    }
  },

  /**
   * Orders with ledger entries in the last 7 days, and how many of them are
   * loss-making on CONFIRMED entries only (an estimate never counts as a
   * loss). A total outside the safe range makes the source unavailable.
   */
  async profitability(container, store_id, now) {
    const ledger = svc<{
      orderIdsInPeriod: (f: Record<string, unknown>) => Promise<string[]>
      orderTotals: (
        store_id: string,
        order_id: string
      ) => Promise<{ overflow: boolean; confirmed: { net: number | null } }[]>
    }>(container, "finance_ledger")
    const ids = await ledger.orderIdsInPeriod({
      store_id,
      from: new Date(now.getTime() - 7 * DAY),
      to: now,
    })
    if (ids.length > PROFIT_ORDERS_MAX) limitReached("profitability")
    let loss = 0
    for (const id of ids) {
      let lossMaking = false
      for (const t of await ledger.orderTotals(store_id, id)) {
        if (t.overflow || t.confirmed.net === null)
          throw Object.assign(new RangeError("total overflow"), {
            reason: "total_unreadable",
          })
        if (t.confirmed.net < 0) lossMaking = true
      }
      if (lossMaking) loss += 1
    }
    return {
      "profitability.orders_measured_7d": ids.length,
      "profitability.loss_making_orders_7d": loss,
    }
  },

  async campaigns(container, store_id) {
    const m = svc<{
      findCampaigns: (
        store_id: string,
        f: { status: string[] },
        p: { limit: number }
      ) => Promise<{ count: number }>
    }>(container, "marketing_ops")
    const by = async (status: string[]) =>
      n((await m.findCampaigns(store_id, { status }, { limit: 1 })).count)
    return {
      "marketing.active_campaigns": await by(["active"]),
      "marketing.awaiting_approval_campaigns": await by(["awaiting_approval"]),
      "marketing.attention_campaigns": await by([...CAMPAIGN_ATTENTION]),
    }
  },

  async system_health(container, store_id, now) {
    const f = await storeFindings(container, store_id, now)
    return {
      "system_health.store_misconfigured_findings": f.filter(
        (x) => x.code === "store_misconfigured"
      ).length,
      "system_health.high_findings": f.filter((x) => x.severity === "high")
        .length,
    }
  },

  async budgets(container, store_id) {
    const gov = svc<{
      listBudgets: (
        f: Record<string, unknown>
      ) => Promise<{ limit_minor: number | null; spent_minor: number }[]>
    }>(container, "governance")
    const rows = await gov.listBudgets({ store_id, limit: AREA_SCAN_MAX })
    if (rows.length >= AREA_SCAN_MAX) limitReached("budgets")
    const set = rows.filter((b) => b.limit_minor !== null)
    return {
      "budgets.configured_count": set.length,
      "budgets.over_limit_count": set.filter(
        (b) => b.spent_minor > (b.limit_minor as number)
      ).length,
    }
  },

  async approvals(container, store_id) {
    const gov = svc<{
      listApprovals: (f: Record<string, unknown>) => Promise<unknown[]>
    }>(container, "governance")
    const rows = await gov.listApprovals({
      store_id,
      decision: "pending",
      limit: AREA_SCAN_MAX,
    })
    if (rows.length >= AREA_SCAN_MAX) limitReached("approvals")
    return { "approvals.pending_count": rows.length }
  },

  async risks(container, store_id) {
    const ex = svc<{
      list: (f: Record<string, unknown>) => Promise<{ count: number }>
    }>(container, "ops_exception")
    let open = 0
    for (const status of ["open", "in_progress", "waiting_approval"])
      open += n(
        (await ex.list({ store_id, kind: "risk_review", status, limit: 1 }))
          .count
      )
    return { "risks.open_risk_review_count": open }
  },

  async objectives(container, store_id) {
    const ceo = svc<{
      listObjectives: (id: string) => Promise<unknown[]>
    }>(container, "commerce_ceo")
    return {
      "objectives.active_count": (await ceo.listObjectives(store_id)).length,
    }
  },
}
