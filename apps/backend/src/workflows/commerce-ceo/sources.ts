import { Modules } from "@medusajs/framework/utils"
import { buildState, type SourceRead } from "../../lib/commerce-ceo/state"
import type {
  BusinessState,
  MetricKey,
  StateSource,
} from "../../lib/commerce-ceo/types"

/**
 * Business state readers (6.8) in the app container. Each source is read
 * through its module's public list methods (counts only, store-scoped) and
 * fails on its own: a module that is not installed, throws or is slow makes
 * that source `unavailable`, never zero. Nothing here writes.
 */
type Container = { resolve: (key: string) => unknown }
type Counts = Partial<Record<MetricKey, number>>

export const SOURCE_TIMEOUT_MS = 10_000
const HOUR = 60 * 60 * 1000

/** Supplier order states that need a human (4.1). */
export const SUPPLIER_ATTENTION_STATES = [
  "submission_uncertain",
  "manual_intervention",
  "blocked_by_policy",
  "rejected",
] as const
export const OPEN_EXCEPTION_STATES = ["open", "in_progress", "waiting_approval"] as const
export const OPEN_CASE_STATES = [
  "new",
  "open",
  "waiting_customer",
  "waiting_internal",
  "escalated",
] as const

class NotInstalled extends Error {}

function service<T>(container: Container, key: string): T {
  try {
    const s = container.resolve(key)
    if (!s) throw new NotInstalled(key)
    return s as T
  } catch {
    throw new NotInstalled(key)
  }
}

type ListWithCount = (...args: any[]) => Promise<{ count: number }>

async function total(fn: ListWithCount, ...args: unknown[]): Promise<number> {
  const r = await fn(...args)
  const n = Number(r?.count)
  if (!Number.isSafeInteger(n) || n < 0) throw Object.assign(new TypeError("bad count"), { reason: "source_error" })
  return n
}

async function sumOver<T extends string>(
  values: readonly T[],
  count: (v: T) => Promise<number>
): Promise<number> {
  let n = 0
  for (const v of values) n += await count(v)
  return n
}

export type SourceReader = (container: Container, store_id: string, now: Date) => Promise<Counts>

/** store_id → the store's sales channel (2.3; a sales channel id stands in until store_profile). */
async function salesChannelOf(container: Container, store_id: string): Promise<string> {
  try {
    const launch = container.resolve("store_launch") as {
      getStore(id: string): Promise<{ sales_channel_id: string }>
    }
    const store = await launch.getStore(store_id)
    return store.sales_channel_id
  } catch {
    if (store_id.startsWith("sc_")) return store_id
    throw Object.assign(new Error("store not resolved"), { reason: "store_not_resolved" })
  }
}

export const READERS: Record<StateSource, SourceReader | null> = {
  async orders(container, store_id, now) {
    const sales_channel_id = await salesChannelOf(container, store_id)
    const orders = service<{ listAndCountOrders: (...a: any[]) => Promise<[unknown[], number]> }>(
      container,
      Modules.ORDER
    )
    const count = async (since: Date) => {
      const [, n] = await orders.listAndCountOrders(
        { sales_channel_id, created_at: { $gte: since } },
        { take: 1, select: ["id"] }
      )
      return Number(n)
    }
    return {
      "orders.count_24h": await count(new Date(now.getTime() - 24 * HOUR)),
      "orders.count_7d": await count(new Date(now.getTime() - 7 * 24 * HOUR)),
    }
  },
  async supplier_orders(container, store_id) {
    const so = service<{ listScoped: ListWithCount }>(container, "supplier_order")
    const by = (status: string) =>
      total(so.listScoped.bind(so), { store_id, status }, { limit: 1 })
    return {
      "supplier_orders.attention_count": await sumOver(SUPPLIER_ATTENTION_STATES, by),
      "supplier_orders.awaiting_approval_count": await by("awaiting_approval"),
    }
  },
  async exceptions(container, store_id) {
    const ex = service<{ list: ListWithCount }>(container, "ops_exception")
    const by = (status: string, severity?: string) =>
      total(ex.list.bind(ex), { store_id, status, ...(severity ? { severity } : {}), limit: 1 })
    return {
      "exceptions.open_count": await sumOver(OPEN_EXCEPTION_STATES, (s) => by(s)),
      "exceptions.high_open_count": await sumOver(OPEN_EXCEPTION_STATES, async (s) =>
        (await by(s, "high")) + (await by(s, "critical"))
      ),
    }
  },
  async ledger(container, store_id, now) {
    const ledger = service<{ listEntries: ListWithCount }>(container, "finance_ledger")
    const from = new Date(now.getTime() - 7 * 24 * HOUR)
    const by = (status: string) =>
      total(ledger.listEntries.bind(ledger), { store_id, status, from, limit: 1 })
    return {
      "ledger.estimated_entries_7d": await by("estimated"),
      "ledger.pending_entries_7d": await by("pending"),
    }
  },
  async support(container, store_id) {
    const support = service<{ listCases: ListWithCount }>(container, "support")
    const by = (status: string) =>
      total(support.listCases.bind(support), store_id, { status }, { limit: 1 })
    return {
      "support.open_cases": await sumOver(OPEN_CASE_STATES, by),
      "support.escalated_cases": await by("escalated"),
    }
  },
  // No campaign module on main yet (PROMPT-013 wave 2-3): shown as unavailable.
  campaigns: null,
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p.finally(() => timer && clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { reason: "source_timeout" })), ms)
    }),
  ])
}

/** Reads every source and assembles the read model. Never throws for a source failure. */
export async function readBusinessState(
  container: Container,
  store_id: string,
  now: Date = new Date(),
  readers: Record<StateSource, SourceReader | null> = READERS,
  timeout_ms: number = SOURCE_TIMEOUT_MS
): Promise<BusinessState> {
  const reads: Partial<Record<StateSource, SourceRead>> = {}
  for (const [source, reader] of Object.entries(readers) as [StateSource, SourceReader | null][]) {
    if (!reader) {
      reads[source] = { ok: false, reason: "source_not_installed" }
      continue
    }
    try {
      const metrics = await withTimeout(reader(container, store_id, now), timeout_ms)
      reads[source] = { ok: true, observed_at: new Date().toISOString(), metrics }
    } catch (e) {
      const reason =
        e instanceof NotInstalled
          ? "source_not_installed"
          : typeof (e as { reason?: unknown })?.reason === "string"
            ? (e as { reason: string }).reason
            : "source_error"
      reads[source] = { ok: false, reason }
    }
  }
  return buildState(store_id, now, reads)
}
