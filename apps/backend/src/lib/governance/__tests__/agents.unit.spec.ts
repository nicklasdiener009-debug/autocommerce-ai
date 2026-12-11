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
  ])("rejects a catalogue entry with %s", (_n, over, msg) => {
    expect(() => assertAgentCatalogue([{ ...base, ...over }])).toThrow(msg)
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
