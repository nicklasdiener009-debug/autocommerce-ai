import type { AgentDefinition } from "../governance/agents"
import { meetsTarget, readMetric } from "./state"
import type {
  BusinessState,
  Label,
  MetricKey,
  ObjectiveTarget,
  Risk,
} from "./types"

/**
 * Deterministic agent rules (6.7, AI off). Each agent watches a fixed set of
 * metrics; a metric that misses its target becomes a decision draft with
 * evidence, alternatives and a recommendation. An unknown metric becomes a
 * note, never a decision on assumed data.
 */
export const RULES_VERSION = "ceo-rules-v1"

export const AGENT_METRICS: Readonly<Record<string, readonly MetricKey[]>> =
  Object.freeze({
    fulfilment_monitor: [
      "supplier_orders.attention_count",
      "supplier_orders.awaiting_approval_count",
    ],
    finance_monitor: [
      "exceptions.high_open_count",
      "ledger.pending_entries_7d",
      "ledger.estimated_entries_7d",
    ],
    support_triage: ["support.open_cases", "support.escalated_cases"],
    ceo_planner: [
      "orders.count_24h",
      "orders.count_7d",
      "exceptions.open_count",
    ],
  })

export type Evidence = {
  source: string
  metric: MetricKey
  value: number
  label: Label
  observed_at: string
  target: { op: "max" | "min"; value: number }
}

export type Alternative = { option: string; summary_code: string }

export type Recommendation =
  | {
      kind: "review"
      escalation: AgentDefinition["escalation"]
      note_code: string
    }
  | {
      kind: "action"
      action: string
      resource: { type: string; id: string }
      params: Record<string, string | number>
      reason_code: string
    }

export type DecisionDraft = {
  agent_id: string
  trigger: string
  objective_version: string
  evidence: Evidence[]
  alternatives: Alternative[]
  recommendation: Recommendation
  expected_impact: {
    label: "estimated"
    metric: MetricKey
    direction: "decrease" | "increase"
    target: number
    baseline: number
  }
  risk: Risk
  confidence_bp: number
  /** Unknown until a pricing or campaign flow can estimate it. */
  financial_impact_minor: null
  financial_impact_label: "unknown"
  rules_version: string
}

export type RuleNote = {
  agent_id: string
  metric: MetricKey
  code: "source_unavailable" | "no_target" | "target_met"
  reason?: string
}

export type TargetInForce = ObjectiveTarget & { objective_version: string }

function riskOf(metric: MetricKey, t: ObjectiveTarget, value: number): Risk {
  if (metric === "exceptions.high_open_count") return "high"
  if (metric === "supplier_orders.attention_count") return "high"
  const gap = Math.abs(value - t.value)
  return gap > Math.max(t.value, 1) ? "medium" : "low"
}

function recommendationFor(
  agent: Readonly<AgentDefinition>,
  store_id: string,
  metric: MetricKey,
  t: ObjectiveTarget
): Recommendation {
  if (
    agent.id === "ceo_planner" &&
    t.op === "min" &&
    metric.startsWith("orders.") &&
    agent.allowed_actions.includes("campaign.draft")
  ) {
    return {
      kind: "action",
      action: "campaign.draft",
      resource: { type: "store", id: store_id },
      params: { metric, target: t.value },
      reason_code: "orders_below_target",
    }
  }
  return {
    kind: "review",
    escalation: agent.escalation,
    note_code: `${metric.replace(".", "_")}_off_target`,
  }
}

/** Runs one agent's rules over the state. Pure and deterministic. */
export function runAgentRules(
  agent: Readonly<AgentDefinition>,
  state: BusinessState,
  targets: ReadonlyMap<MetricKey, TargetInForce>
): { decisions: DecisionDraft[]; notes: RuleNote[] } {
  const decisions: DecisionDraft[] = []
  const notes: RuleNote[] = []
  for (const metric of AGENT_METRICS[agent.id] ?? []) {
    const t = targets.get(metric)
    if (!t) {
      notes.push({ agent_id: agent.id, metric, code: "no_target" })
      continue
    }
    const r = readMetric(state, metric)
    if (!r.available) {
      notes.push({
        agent_id: agent.id,
        metric,
        code: "source_unavailable",
        reason: r.reason,
      })
      continue
    }
    if (meetsTarget(t, r.value)) {
      notes.push({ agent_id: agent.id, metric, code: "target_met" })
      continue
    }
    const recommendation = recommendationFor(agent, state.store_id, metric, t)
    decisions.push({
      agent_id: agent.id,
      trigger: `objective_miss:${metric}`,
      objective_version: t.objective_version,
      evidence: [
        {
          source: metric.split(".")[0],
          metric,
          value: r.value,
          label: r.label,
          observed_at: r.observed_at,
          target: { op: t.op, value: t.value },
        },
      ],
      alternatives: [
        { option: "no_action", summary_code: "metric_stays_off_target" },
        recommendation.kind === "action"
          ? {
              option: recommendation.action,
              summary_code: recommendation.reason_code,
            }
          : { option: "review", summary_code: recommendation.note_code },
      ],
      recommendation,
      expected_impact: {
        label: "estimated",
        metric,
        direction: t.op === "max" ? "decrease" : "increase",
        target: t.value,
        baseline: r.value,
      },
      risk: riskOf(metric, t, r.value),
      confidence_bp: 5000,
      financial_impact_minor: null,
      financial_impact_label: "unknown",
      rules_version: RULES_VERSION,
    })
  }
  return { decisions, notes }
}
