import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  AGENTS,
  AGENT_IDS,
  agentActionsMap,
  agentCatalogueView,
  assertAgentCatalogue,
  enabledAgents,
  lookupAgent,
  type AgentDefinition,
} from "../agents"
import { lookupAction } from "../catalogue"
import * as agentsModule from "../agents"

/** Runtime agent catalogue (commerce-operations.md 6.7, AG-011-02). */
describe("runtime agent catalogue", () => {
  const base: AgentDefinition = {
    id: "test_agent",
    purpose: "test",
    allowed_actions: ["price.propose"],
    reads: ["ledger"],
    outputs: ["decision_draft"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
    max_runs_per_day: 1,
    escalation: "owner_review",
    enabled: true,
    ai: "off",
  }

  it("lists only known, non-governance actions and never ai.invoke", () => {
    for (const a of AGENTS) {
      expect(a.allowed_actions.length).toBeGreaterThan(0)
      for (const action of a.allowed_actions) {
        const entry = lookupAction(action)
        expect(entry).not.toBeNull()
        expect(entry?.admin_only).toBeFalsy()
        expect(action.startsWith("governance.")).toBe(false)
        expect(action).not.toBe("ai.invoke")
      }
      expect(a.ai).toBe("off")
    }
  })

  it("has unique ids and enabled agents in catalogue order", () => {
    expect(new Set(AGENT_IDS).size).toBe(AGENT_IDS.length)
    expect(enabledAgents().map((a) => a.id)).toEqual([
      "fulfilment_monitor",
      "finance_monitor",
      "support_triage",
      "ceo_planner",
    ])
  })

  it("is deeply frozen: no agent can edit an entry or add one", () => {
    expect(Object.isFrozen(AGENTS)).toBe(true)
    expect(() => {
      ;(AGENTS as AgentDefinition[]).push(base)
    }).toThrow()
    const a = AGENTS[0] as AgentDefinition
    expect(() => {
      ;(a.allowed_actions as string[]).push("governance.set_autonomy")
    }).toThrow()
    expect(() => {
      ;(a as { max_runs_per_day: number }).max_runs_per_day = 999
    }).toThrow()
  })

  it("exports no function that creates, edits or removes an agent", () => {
    const fns = Object.entries(agentsModule)
      .filter(([, v]) => typeof v === "function")
      .map(([k]) => k)
      .sort()
    expect(fns).toEqual([
      "agentActionsMap",
      "agentCatalogueView",
      "assertAgentCatalogue",
      "enabledAgents",
      "lookupAgent",
    ])
  })

  it("hands out copies, so changing them cannot change the catalogue", () => {
    const map = agentActionsMap()
    map.ceo_planner.push("governance.lift_pause")
    map.intruder = ["refund.execute"]
    expect(agentActionsMap().ceo_planner).toEqual([
      "price.propose",
      "campaign.draft",
    ])
    expect(agentActionsMap().intruder).toBeUndefined()
    const view = agentCatalogueView()
    view[0].allowed_actions.push("refund.execute")
    expect(lookupAgent(view[0].id)?.allowed_actions).not.toContain(
      "refund.execute"
    )
  })

  it("looks agents up by id only", () => {
    expect(lookupAgent("finance_monitor")?.escalation).toBe("owner_review")
    expect(lookupAgent("nobody")).toBeNull()
    expect(lookupAgent(42)).toBeNull()
  })

  it.each<[string, Partial<AgentDefinition>, RegExp]>([
    ["bad id", { id: "X" }, /invalid/],
    ["AI on", { ai: "on" as never }, /AI off/],
    ["no actions", { allowed_actions: [] }, /at least one action/],
    ["unknown action", { allowed_actions: ["nope.do"] }, /unknown action/],
    [
      "governance action",
      { allowed_actions: ["governance.set_autonomy"] },
      /may not hold/,
    ],
    ["ai.invoke", { allowed_actions: ["ai.invoke"] }, /ai.invoke/],
    ["zero runs", { max_runs_per_day: 0 }, /max_runs_per_day/],
    ["fraction runs", { max_runs_per_day: 1.5 }, /max_runs_per_day/],
    ["too many runs", { max_runs_per_day: 1000 }, /max_runs_per_day/],
    ["no input contract", { reads: [] }, /input contract/],
    ["unknown input", { reads: ["customers" as never] }, /unknown input/],
    ["no output contract", { outputs: [] }, /output contract/],
    ["unknown output", { outputs: ["child_agent" as never] }, /unknown output/],
    ["a budget", { budget_limit_minor_per_day: 100 as never }, /budget limit/],
    ["missing audit", { audit: ["cycle_step_log"] }, /audit must include/],
  ])("rejects a catalogue entry with %s", (_n, over, msg) => {
    expect(() => assertAgentCatalogue([{ ...base, ...over }])).toThrow(msg)
  })

  it("every agent has purpose, input and output contracts, a 0 budget and full audit (43)", () => {
    for (const a of AGENTS) {
      expect(a.purpose.length).toBeGreaterThan(10)
      expect(a.reads.length).toBeGreaterThan(0)
      expect(a.outputs.length).toBeGreaterThan(0)
      expect(a.budget_limit_minor_per_day).toBe(0)
      expect([...a.audit].sort()).toEqual([
        "business_decision",
        "cycle_step_log",
        "governance_audit",
      ])
      expect(Object.isFrozen(a.reads)).toBe(true)
    }
  })

  it("rejects duplicate ids and accepts a valid list", () => {
    expect(() => assertAgentCatalogue([base, base])).toThrow(/duplicated/)
    expect(() => assertAgentCatalogue([base])).not.toThrow()
  })

  /**
   * Static guard: the runtime CEO code never calls a governance method that
   * records a human decision or changes policy, so no agent can reach one.
   */
  it("commerce CEO code calls no governance decision or policy method", () => {
    const roots = [
      join(__dirname, "../../commerce-ceo"),
      join(__dirname, "../../../workflows/commerce-ceo"),
      join(__dirname, "../../../modules/commerce-ceo"),
      join(__dirname, "../../../api/admin/ac/commerce-ceo"),
    ]
    const files: string[] = [join(__dirname, "../agents.ts")]
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isDirectory()) {
          if (f !== "__tests__") walk(p)
        } else if (p.endsWith(".ts")) files.push(p)
      }
    }
    roots.forEach(walk)
    const forbidden =
      /\.(decideActionApproval|decideApproval|cancelApproval|setBudgetLimit|setAutonomy|liftPause|resolveReservation|confirm|authorize)\s*\(/
    for (const f of files) {
      expect([f, forbidden.test(readFileSync(f, "utf8"))]).toEqual([f, false])
    }
    expect(files.length).toBeGreaterThan(10)
  })
})
