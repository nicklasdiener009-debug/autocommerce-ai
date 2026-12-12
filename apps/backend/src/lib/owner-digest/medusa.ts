import type { MedusaContainer } from "@medusajs/framework/types"
import { buildMeasurement, containerMeasurementSource } from "../analytics/read"
import { activeAlerts } from "../alerts/medusa"
import { MARKETS } from "../validation/types"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { GOVERNANCE_MODULE } from "../../modules/governance"
import { OPS_EXCEPTION_MODULE } from "../../modules/ops-exception"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch"
import { SUPPORT_MODULE } from "../../modules/support"
import type { DigestPorts } from "./types"

const LEDGER_MAX = 2000
const APPROVALS_MAX = 200
const OPEN = ["open", "in_progress", "waiting_approval"] as const
const HIGH = ["high", "critical"] as const

/** Read-only Medusa wiring of the digest ports. */
export function containerPorts(c: MedusaContainer, now: Date): DigestPorts {
  const r = <T>(k: string) => c.resolve<T>(k) as any
  // Measurement is scoped by sales channel; every other module by store profile id.
  const channels = new Map<string, string>()
  return {
    async stores() {
      const list: { id: string; sales_channel_id: string }[] =
        await r(STORE_LAUNCH_MODULE).listStores()
      for (const s of list) channels.set(s.id, s.sales_channel_id)
      return list.map((s) => s.id)
    },
    markets: () => MARKETS,
    measurement: (store_id, market, from, to) =>
      buildMeasurement(
        containerMeasurementSource(c),
        {
          store_id: channels.get(store_id) ?? store_id,
          market: market as (typeof MARKETS)[number],
          from,
          to,
        },
        now
      ),
    async ledger(store_id, kind, start, end) {
      const svc = r(FINANCE_LEDGER_MODULE)
      const out: { currency: string; amount_minor: number }[] = []
      let truncated = false
      for (let offset = 0; ; offset += 200) {
        if (offset >= LEDGER_MAX) {
          truncated = true
          break
        }
        const page = await svc.listEntries({
          store_id,
          kind,
          from: start,
          to: new Date(end.getTime() - 1),
          limit: 200,
          offset,
        })
        out.push(...page.entries)
        if (offset + 200 >= page.count) break
      }
      return { entries: out, truncated }
    },
    async exceptions(store_id) {
      const ex = r(OPS_EXCEPTION_MODULE)
      let open = 0
      let high = 0
      for (const status of OPEN) {
        open += (await ex.list({ store_id, status, limit: 1 })).count
        for (const severity of HIGH)
          high += (await ex.list({ store_id, status, severity, limit: 1 }))
            .count
      }
      return { open, high_open: high }
    },
    async cases(store_id, since, max) {
      const support = r(SUPPORT_MODULE)
      const out: any[] = []
      for (let offset = 0; offset < max; offset += 100) {
        const page = await support.listCases(
          store_id,
          {},
          { limit: 100, offset }
        )
        out.push(...page.cases)
        const last = page.cases[page.cases.length - 1]
        if (
          page.cases.length < 100 ||
          new Date(last.created_at).getTime() < since.getTime()
        )
          break
      }
      return out
    },
    async pendingApprovals(store_id) {
      const rows = await r(GOVERNANCE_MODULE).listApprovals({
        store_id,
        decision: "pending",
        limit: APPROVALS_MAX + 1,
      })
      return {
        count: Math.min(rows.length, APPROVALS_MAX),
        truncated: rows.length > APPROVALS_MAX,
      }
    },
    async alerts() {
      return (await activeAlerts(c)).map((a) => ({
        rule: a.rule,
        severity: a.severity,
        summary: a.summary,
      }))
    },
    async pauses() {
      const { current } = await r(GOVERNANCE_MODULE).listPauses({
        active_only: true,
      })
      return current.map((p: any) =>
        p.target ? `${p.scope}:${p.target}` : String(p.scope)
      )
    },
  }
}
