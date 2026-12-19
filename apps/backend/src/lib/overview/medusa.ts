import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { activeAlerts } from "../alerts/medusa"
import { majorToMinor } from "../finance/medusa-facts"
import { containerMonitoringPorts } from "../monitoring/medusa"
import { monitoringReport } from "../monitoring/load"
import { ttlMemo } from "./memo"
import { GOVERNANCE_MODULE } from "../../modules/governance"
import { OPS_EXCEPTION_MODULE } from "../../modules/ops-exception"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch"
import { SUPPORT_MODULE } from "../../modules/support"
import type { OverviewPorts } from "./build"

const ORDER_FIELDS = [
  "id",
  "created_at",
  "currency_code",
  "payment_collections.payments.currency_code",
  "payment_collections.payments.captures.amount",
]

type OrderRow = {
  created_at: string | Date
  currency_code?: string | null
  payment_collections?:
    | {
        payments?:
          | {
              currency_code?: string | null
              captures?: { amount?: unknown }[] | null
            }[]
          | null
      }[]
    | null
}

/** Captured minor units of one order; null when any capture is unreadable. */
export function capturedMinor(
  o: OrderRow,
  storeCurrency: string
): number | null {
  const want = storeCurrency.toLowerCase()
  let sum = 0
  for (const pc of o.payment_collections ?? [])
    for (const p of pc?.payments ?? []) {
      const cur = p?.currency_code ?? o.currency_code
      // M3: never add another currency's amount into the store's currency.
      if (!cur || cur.toLowerCase() !== want) return null
      for (const c of p?.captures ?? []) {
        const v = majorToMinor(c?.amount, cur)
        if (v === null) return null
        sum += v
      }
    }
  return Number.isSafeInteger(sum) ? sum : null
}

/** L5: supplier findings per store, reused for at most 60 s (successes only). */
export const SUPPLIER_MEMO_TTL_MS = 60_000
const supplierMemo =
  ttlMemo<{ code: string; severity: string }[]>(SUPPLIER_MEMO_TTL_MS)

/** Read-only wiring over the module services and Medusa's order graph. */
export function containerOverviewPorts(c: MedusaContainer): OverviewPorts {
  const exc = () => c.resolve<any>(OPS_EXCEPTION_MODULE)
  const gov = () => c.resolve<any>(GOVERNANCE_MODULE)
  const support = () => c.resolve<any>(SUPPORT_MODULE)
  return {
    now: () => new Date(),
    listStores: async () => {
      const profiles = (
        await c.resolve<any>(STORE_LAUNCH_MODULE).listStores()
      ).map((s: any) => ({
        id: s.id,
        sales_channel_id: s.sales_channel_id,
        market: s.market,
        currency: s.currency,
        configured: true,
      }))
      // L4: a channel without a profile is listed as "unconfigured", not hidden.
      const known = new Set(profiles.map((p: any) => p.sales_channel_id))
      const channels = await c
        .resolve<any>(Modules.SALES_CHANNEL)
        .listSalesChannels({}, { select: ["id"], take: 200 })
      const extra = (channels as { id: string }[])
        .filter((ch) => !known.has(ch.id))
        .map((ch) => ({
          id: ch.id,
          sales_channel_id: ch.id,
          market: "unconfigured",
          currency: "",
          configured: false,
        }))
      return [...profiles, ...extra]
    },
    alerts: () => activeAlerts(c),
    pauses: async () => (await gov().listPauses({ active_only: true })).current,
    async orders(store, since, cap) {
      const query = c.resolve(ContainerRegistrationKeys.QUERY) as any
      const { data } = await query.graph({
        entity: "order",
        fields: ORDER_FIELDS,
        filters: {
          sales_channel_id: store.sales_channel_id,
          created_at: { $gte: since.toISOString() },
        },
        pagination: { take: cap + 1, order: { created_at: "DESC" } },
      })
      return (data as OrderRow[]).map((o) => ({
        created_at: o.created_at,
        captured_minor: capturedMinor(o, store.currency),
      }))
    },
    async orderCount(store, from, to) {
      // B124-05: a count read (take 1) instead of loading every order.
      const query = c.resolve(ContainerRegistrationKeys.QUERY) as any
      const { metadata } = await query.graph({
        entity: "order",
        fields: ["id"],
        filters: {
          sales_channel_id: store.sales_channel_id,
          created_at: { $gte: from.toISOString(), $lte: to.toISOString() },
        },
        pagination: { take: 1, skip: 0 },
      })
      const n = Number(metadata?.count)
      if (!Number.isSafeInteger(n) || n < 0)
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "order_count")
      return n
    },
    async openExceptions(store, severity) {
      return (
        await exc().list({
          store_id: store.sales_channel_id,
          status: "open",
          severity,
          limit: 1,
        })
      ).count
    },
    async pendingApprovals(store) {
      // Approvals may be keyed by profile id or channel id (stand-in rule).
      const PAGE = 100
      const keys = [...new Set([store.id, store.sales_channel_id])]
      let total = 0
      for (const key of keys)
        total += (
          await gov().listApprovals({
            store_id: key,
            decision: "pending",
            limit: PAGE + 1,
          })
        ).length
      return { pending: Math.min(total, PAGE), capped: total > PAGE }
    },
    async supportEscalated(store) {
      return (
        await support().listCases(
          store.sales_channel_id,
          { status: "escalated" },
          { limit: 1 }
        )
      ).count
    },
    async supportWindow(store, from, to) {
      return support().countWindow(store.sales_channel_id, from, to)
    },
    async supplierFindings(store) {
      return supplierMemo.get(store.id, async () => {
        const r = await monitoringReport(containerMonitoringPorts(c), {
          store_id: store.id,
        })
        return r.findings.map((f) => ({ code: f.code, severity: f.severity }))
      })
    },
  }
}
