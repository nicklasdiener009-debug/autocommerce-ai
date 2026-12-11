import fc from "fast-check"
import { AGENTS, enabledAgents, lookupAgent } from "../../governance/agents"
import { AGENT_METRICS, RULES_VERSION, runAgentRules } from "../rules"
import { mergeTargets } from "../state"
import type { MetricKey } from "../types"
import { OBSERVED, STORE, stateWith } from "./fixtures"

const agent = (id: string) => lookupAgent(id)!
const targets = (
  list: { metric: MetricKey; op: "max" | "min"; value: number }[]
) => mergeTargets([{ key: "ops", version: 3, targets: list }]).targets

describe("deterministic agent rules (6.7)", () => {
  it("covers every enabled agent and only enabled agents have metrics", () => {
    for (const a of enabledAgents())
      expect(AGENT_METRICS[a.id]?.length).toBeGreaterThan(0)
    for (const a of AGENTS.filter((x) => !x.enabled))
      expect(AGENT_METRICS[a.id]).toBeUndefined()
  })

  it("records nothing when every target is met", () => {
    const r = runAgentRules(
      agent("fulfilment_monitor"),
      stateWith(),
      mergeTargets([]).targets
    )
    expect(r.decisions).toEqual([])
    expect(r.notes.map((n) => n.code)).toEqual(["target_met", "target_met"])
  })

  it("turns a missed max target into a review decision with evidence and alternatives", () => {
    const s = stateWith({
      support: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "support.open_cases": 40, "support.escalated_cases": 1 },
      },
    })
    const r = runAgentRules(
      agent("support_triage"),
      s,
      mergeTargets([]).targets
    )
    expect(r.decisions).toHaveLength(1)
    const d = r.decisions[0]
    expect(d).toMatchObject({
      agent_id: "support_triage",
      trigger: "objective_miss:support.open_cases",
      objective_version: "default-v1",
      recommendation: {
        kind: "review",
        escalation: "owner_review",
        note_code: "support_open_cases_off_target",
      },
      expected_impact: {
        label: "estimated",
        metric: "support.open_cases",
        direction: "decrease",
        target: 25,
        baseline: 40,
      },
      risk: "low",
      financial_impact_minor: null,
      financial_impact_label: "unknown",
      rules_version: RULES_VERSION,
    })
    expect(d.evidence).toEqual([
      {
        source: "support",
        metric: "support.open_cases",
        value: 40,
        label: "actual",
        observed_at: OBSERVED,
        target: { op: "max", value: 25 },
      },
    ])
    expect(d.alternatives.map((a) => a.option)).toEqual(["no_action", "review"])
  })

  it("recommends a campaign draft (an allowed action) when orders miss a min target", () => {
    const s = stateWith({
      orders: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "orders.count_24h": 1, "orders.count_7d": 20 },
      },
    })
    const r = runAgentRules(
      agent("ceo_planner"),
      s,
      targets([
        { metric: "orders.count_24h", op: "min", value: 4 },
        { metric: "exceptions.open_count", op: "max", value: 10 },
      ])
    )
    expect(r.decisions).toHaveLength(1)
    expect(r.decisions[0].recommendation).toEqual({
      kind: "action",
      action: "campaign.draft",
      resource: { type: "store", id: STORE },
      params: { metric: "orders.count_24h", target: 4 },
      reason_code: "orders_below_target",
    })
    expect(r.decisions[0].alternatives[1]).toEqual({
      option: "campaign.draft",
      summary_code: "orders_below_target",
    })
    expect(r.decisions[0].objective_version).toBe("ops@v3")
    expect(agent("ceo_planner").allowed_actions).toContain("campaign.draft")
    expect(r.notes.find((n) => n.metric === "orders.count_7d")?.code).toBe(
      "no_target"
    )
  })

  it("never decides on an unavailable source", () => {
    const s = stateWith({
      supplier_orders: { ok: false, reason: "source_not_installed" },
    })
    const r = runAgentRules(
      agent("fulfilment_monitor"),
      s,
      mergeTargets([]).targets
    )
    expect(r.decisions).toEqual([])
    expect(r.notes).toEqual([
      {
        agent_id: "fulfilment_monitor",
        metric: "supplier_orders.attention_count",
        code: "source_unavailable",
        reason: "source_not_installed",
      },
      {
        agent_id: "fulfilment_monitor",
        metric: "supplier_orders.awaiting_approval_count",
        code: "source_unavailable",
        reason: "source_not_installed",
      },
    ])
  })

  it("grades risk: high for attention and high-severity metrics, medium for a doubled gap", () => {
    const s = stateWith({
      supplier_orders: {
        ok: true,
        observed_at: OBSERVED,
        metrics: {
          "supplier_orders.attention_count": 1,
          "supplier_orders.awaiting_approval_count": 11,
        },
      },
      exceptions: {
        ok: true,
        observed_at: OBSERVED,
        metrics: {
          "exceptions.open_count": 0,
          "exceptions.high_open_count": 2,
        },
      },
    })
    const f = runAgentRules(
      agent("fulfilment_monitor"),
      s,
      mergeTargets([]).targets
    )
    expect(f.decisions.map((d) => d.risk)).toEqual(["high", "medium"])
    const fin = runAgentRules(
      agent("finance_monitor"),
      s,
      mergeTargets([]).targets
    )
    expect(fin.decisions.map((d) => d.risk)).toEqual(["high"])
  })

  it("an agent without metrics (disabled) decides nothing", () => {
    expect(
      runAgentRules(
        agent("pricing_analyst"),
        stateWith(),
        mergeTargets([]).targets
      )
    ).toEqual({ decisions: [], notes: [] })
  })

  it("is deterministic and decides exactly when the target is missed (property)", () => {
    fc.assert(
      fc.property(fc.nat(100), fc.nat(100), (value, target) => {
        const s = stateWith({
          support: {
            ok: true,
            observed_at: OBSERVED,
            metrics: {
              "support.open_cases": value,
              "support.escalated_cases": 0,
            },
          },
        })
        const t = targets([
          { metric: "support.open_cases", op: "max", value: target },
        ])
        const a = runAgentRules(agent("support_triage"), s, t)
        expect(runAgentRules(agent("support_triage"), s, t)).toEqual(a)
        expect(a.decisions.length).toBe(value > target ? 1 : 0)
      })
    )
  })
})
