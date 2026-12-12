import { MedusaError } from "@medusajs/framework/utils"
import { lookupAction, type BudgetCategory } from "./catalogue"

/**
 * Runtime agent catalogue (commerce-operations.md 6.7, DRAFT wave 2,
 * AG-011-02). Code only: there is no table, no route and no method that
 * creates, edits or removes an agent, so an agent cannot create agents or
 * change this catalogue. Agents are deterministic rules run by the operating
 * cycle (src/workflows/commerce-ceo); AI is off (EUR 0 budget, D-014), so no
 * agent lists `ai.invoke` and every agent has a deterministic path.
 *
 * `allowed_actions` is what governance lets the agent request (6.2 step 3,
 * wired through the governance module option `agent_actions`). No agent may
 * hold a `governance.*` action; `assertAgentCatalogue` proves it at load.
 */
export type AgentEscalation = "owner_review" | "ops_exception"

export type AgentDefinition = {
  id: string
  purpose: string
  allowed_actions: readonly string[]
  budget_category?: BudgetCategory
  max_runs_per_day: number
  escalation: AgentEscalation
  /** false = defined but not run by cycles yet (no state source on main). */
  enabled: boolean
  /** Always "off" while the AI budget is 0; the deterministic rule runs. */
  ai: "off"
}

export const AGENT_ID = /^[a-z][a-z0-9_]{2,47}$/

const definitions: AgentDefinition[] = [
  {
    id: "fulfilment_monitor",
    purpose:
      "Watches supplier orders that need attention and fulfilment exceptions; recommends reviews or cancellations",
    allowed_actions: ["supplier_order.cancel"],
    max_runs_per_day: 48,
    escalation: "ops_exception",
    enabled: true,
    ai: "off",
  },
  {
    id: "finance_monitor",
    purpose:
      "Watches open finance exceptions and ledger entries that are not final; recommends reviews or refund requests",
    allowed_actions: ["refund.request"],
    max_runs_per_day: 48,
    escalation: "owner_review",
    enabled: true,
    ai: "off",
  },
  {
    id: "support_triage",
    purpose:
      "Watches open and escalated support cases against the store's objectives; recommends staffing reviews",
    allowed_actions: ["support.draft"],
    max_runs_per_day: 48,
    escalation: "owner_review",
    enabled: true,
    ai: "off",
  },
  {
    id: "ceo_planner",
    purpose:
      "Compares order volume and the open exception load with the store's objectives and records decisions for the owner",
    allowed_actions: ["price.propose", "campaign.draft"],
    max_runs_per_day: 48,
    escalation: "owner_review",
    enabled: true,
    ai: "off",
  },
  {
    id: "pricing_analyst",
    purpose:
      "Recommends price proposals from contribution data (wave 3: needs the PROMPT-012 proposal flow)",
    allowed_actions: ["price.propose"],
    max_runs_per_day: 4,
    escalation: "owner_review",
    enabled: false,
    ai: "off",
  },
  {
    id: "marketing_planner",
    purpose:
      "Drafts campaign plans (wave 3: needs the PROMPT-013 plans and consent flow)",
    allowed_actions: ["campaign.draft"],
    max_runs_per_day: 4,
    escalation: "owner_review",
    enabled: false,
    ai: "off",
  },
]

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v)
    }
  }
  return value
}

const invalidAgent = (message: string) =>
  new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `invalid_agent_catalogue: ${message}`
  )

/** Throws when an entry breaks a catalogue rule (run at module load and in tests). */
export function assertAgentCatalogue(list: readonly AgentDefinition[]): void {
  const seen = new Set<string>()
  for (const a of list) {
    if (!AGENT_ID.test(a.id)) throw invalidAgent(`agent id ${a.id} is invalid`)
    if (seen.has(a.id)) throw invalidAgent(`agent id ${a.id} is duplicated`)
    seen.add(a.id)
    if (a.ai !== "off") throw invalidAgent(`agent ${a.id} must have AI off`)
    if (a.allowed_actions.length === 0) {
      // Pauses are checked per action (6.5); an agent with no action could
      // not be stopped by an action-category pause.
      throw invalidAgent(`agent ${a.id} needs at least one action`)
    }
    for (const action of a.allowed_actions) {
      const entry = lookupAction(action)
      if (!entry) throw invalidAgent(`agent ${a.id}: unknown action ${action}`)
      if (entry.admin_only || action.startsWith("governance.")) {
        throw invalidAgent(`agent ${a.id} may not hold ${action}`)
      }
      if (action === "ai.invoke") {
        throw invalidAgent(`agent ${a.id} may not hold ai.invoke (AI budget 0)`)
      }
    }
    if (
      !Number.isSafeInteger(a.max_runs_per_day) ||
      a.max_runs_per_day < 1 ||
      a.max_runs_per_day > 288
    ) {
      throw invalidAgent(`agent ${a.id}: max_runs_per_day out of range`)
    }
  }
}

assertAgentCatalogue(definitions)

export const AGENTS: readonly Readonly<AgentDefinition>[] = deepFreeze(
  definitions.map((d) => ({ ...d, allowed_actions: [...d.allowed_actions] }))
)

export const AGENT_IDS: readonly string[] = Object.freeze(
  AGENTS.map((a) => a.id)
)

/** The agent, or null when unknown. */
export function lookupAgent(id: unknown): Readonly<AgentDefinition> | null {
  if (typeof id !== "string") return null
  return AGENTS.find((a) => a.id === id) ?? null
}

/** Agents the operating cycle runs, in catalogue order. */
export function enabledAgents(): readonly Readonly<AgentDefinition>[] {
  return AGENTS.filter((a) => a.enabled)
}

/**
 * Value for the governance module option `agent_actions` (6.2 step 3). A
 * fresh copy each call, so a caller cannot change the catalogue through it.
 */
export function agentActionsMap(): Record<string, string[]> {
  return Object.fromEntries(
    enabledAgents().map((a) => [a.id, [...a.allowed_actions]])
  )
}

/** Read model for GET /admin/ac/commerce-ceo/agents. */
export function agentCatalogueView() {
  return AGENTS.map((a) => ({ ...a, allowed_actions: [...a.allowed_actions] }))
}
