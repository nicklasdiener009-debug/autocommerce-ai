import { buildReport, periodFor } from "../../lib/commerce-ceo/report"
import type { ReportKind } from "../../lib/commerce-ceo/types"
import type { GovernanceActor } from "../../lib/ops/governance-port"
import { COMMERCE_CEO_MODULE } from "../../modules/commerce-ceo"
import type CommerceCeoModuleService from "../../modules/commerce-ceo/service"
import type { ReportRow } from "../../modules/commerce-ceo/service"
import { readBusinessState } from "./sources"

/**
 * Report generation (6.8, brief deliverable 6): reads the current business
 * state and the period's decisions and cycles, builds the labelled report
 * and stores it. A record only; nothing is sent.
 */
type Container = { resolve: (key: string) => unknown }

export async function generateReport(
  container: Container,
  input: {
    store_id: string
    kind: ReportKind
    period: { start: Date; end: Date }
    idempotency_key: string
  },
  actor: GovernanceActor,
  now: Date = new Date()
): Promise<{ report: ReportRow; created: boolean }> {
  const ceo = container.resolve(COMMERCE_CEO_MODULE) as CommerceCeoModuleService
  const range = { from: input.period.start, to: input.period.end }
  const [state, decisions, cycles, proposals] = await Promise.all([
    readBusinessState(container, input.store_id, now),
    ceo.listDecisions(input.store_id, range, { limit: 100 }),
    ceo.listCycles(input.store_id, range, { limit: 100 }),
    ceo.countOpenProposals(input.store_id),
  ])
  const body = buildReport({
    kind: input.kind,
    store_id: input.store_id,
    period: input.period,
    generated_at: now,
    state,
    decisions: decisions.decisions,
    decisions_total: decisions.count,
    cycles: cycles.cycles,
    proposals_pending: proposals,
  })
  return ceo.saveReport(
    {
      store_id: input.store_id,
      kind: input.kind,
      period: input.period,
      idempotency_key: input.idempotency_key,
      body: body as unknown as Record<string, unknown>,
    },
    actor
  )
}

export { periodFor }
