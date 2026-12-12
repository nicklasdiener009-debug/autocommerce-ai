import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { activeAlerts } from "../alerts/medusa"
import { majorToMinor } from "../finance/medusa-facts"
import { containerMonitoringPorts } from "../monitoring/medusa"
import { monitoringReport } from "../monitoring/load"
import { loadSupportAnalytics } from "../support/analytics"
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
export function capturedMinor(o: OrderRow): number | null {
  let sum = 0
  for (const pc of o.payment_collections ?? [])
    for (const p of pc?.payments ?? []) {
      const cur = p?.currency_code ?? o.currency_code
      if (!cur) return null
      for (const c of p?.captures ?? []) {
        const v = majorToMinor(c?.amount, cur)
        if (v === null) return null
        sum += v
      }
    }
  return Number.isSafeInteger(sum) ? sum : null
}

/** Read-only wiring over the module services and Medusa's order graph. */
export function containerOverviewPorts(c: MedusaContainer): OverviewPorts {
  const exc = () => c.resolve<any>(OPS_EXCEPTION_MODULE)
  const gov = () => c.resolve<any>(GOVERNANCE_MODULE)
  const support = () => c.resolve<any>(SUPPORT_MODULE)
  return {
    now: () => new Date(),
    listStores: async () =>
      (await c.resolve<any>(STORE_LAUNCH_MODULE).listStores()).map(
        (s: any) => ({
          id: s.id,
          sales_channel_id: s.sales_channel_id,
          market: s.market,
          currency: s.currency,
        })
      ),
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
        captured_minor: capturedMinor(o),
      }))
    },
    async openExceptions(storeId, severity) {
      return (
        await exc().list({
          store_id: storeId,
          status: "open",
          severity,
          limit: 1,
        })
      ).count
    },
    async pendingApprovals(storeId) {
      // Page size 100 is the service's own cap; a full page is reported as is.
      return (
        await gov().listApprovals({
          store_id: storeId,
          decision: "pending",
          limit: 100,
        })
      ).length
    },
    async supportEscalated(storeId) {
      return (
        await support().listCases(
          storeId,
          { status: "escalated" },
          { limit: 1 }
        )
      ).count
    },
    async supportWindow(storeId, from, to) {
      const a = await loadSupportAnalytics(support(), storeId, { from, to })
      if (a.cases_total.value === null)
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "incomplete")
      return {
        total: a.cases_total.value,
        escalated: a.escalation_rate_bp.escalated_cases,
      }
    },
    async supplierFindings(storeId) {
      const r = await monitoringReport(containerMonitoringPorts(c), {
        store_id: storeId,
      })
      return r.findings.map((f) => ({ code: f.code, severity: f.severity }))
    },
  }
}
