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

/** Business-state sources an agent may read (its input contract, 43). */
export const AGENT_INPUT_SOURCES = [
  "orders",
  "supplier_orders",
  "exceptions",
  "ledger",
  "support",
  "campaigns",
  "stores",
  "markets",
  "products",
  "suppliers",
  "inventory",
  "revenue",
  "costs",
  "refunds",
  "profitability",
  "system_health",
  "budgets",
  "approvals",
  "risks",
  "objectives",
] as const
export type AgentInputSource = (typeof AGENT_INPUT_SOURCES)[number]

/** What an agent run may produce (its output contract, 43). */
export const AGENT_OUTPUTS = [
  "decision_draft",
  "rule_note",
  "approval_request",
] as const
export type AgentOutput = (typeof AGENT_OUTPUTS)[number]

/** Records every agent run leaves behind (its audit requirement, 43). */
export const AGENT_AUDIT = [
  "cycle_step_log",
  "business_decision",
  "governance_audit",
] as const
export type AgentAudit = (typeof AGENT_AUDIT)[number]

export type AgentDefinition = {
  id: string
  purpose: string
  allowed_actions: readonly string[]
  budget_category?: BudgetCategory
  /** Input contract: the only business-state sources the agent reads. */
  reads: readonly AgentInputSource[]
  /** Output contract: the only things a run may produce. */
  outputs: readonly AgentOutput[]
  /**
   * Budget limit per day in minor units the agent may commit by itself.
   * 0 for every agent (EUR 0, D-014): spend only ever goes through an
   * approval. Code only; no agent can change it.
   */
  budget_limit_minor_per_day: 0
  /** Audit records every run must write. */
  audit: readonly AgentAudit[]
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
    reads: ["supplier_orders"],
    outputs: ["decision_draft", "rule_note", "approval_request"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    reads: ["exceptions", "ledger"],
    outputs: ["decision_draft", "rule_note", "approval_request"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    reads: ["support"],
    outputs: ["decision_draft", "rule_note", "approval_request"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    reads: ["orders", "exceptions"],
    outputs: ["decision_draft", "rule_note", "approval_request"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    reads: ["ledger"],
    outputs: ["decision_draft", "rule_note"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    reads: ["campaigns"],
    outputs: ["decision_draft", "rule_note"],
    budget_limit_minor_per_day: 0,
    audit: ["cycle_step_log", "business_decision", "governance_audit"],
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
    if (a.reads.length === 0) {
      throw invalidAgent(`agent ${a.id} needs an input contract`)
    }
    for (const r of a.reads) {
      if (!(AGENT_INPUT_SOURCES as readonly string[]).includes(r))
        throw invalidAgent(`agent ${a.id}: unknown input ${r}`)
    }
    if (a.outputs.length === 0) {
      throw invalidAgent(`agent ${a.id} needs an output contract`)
    }
    for (const o of a.outputs) {
      if (!(AGENT_OUTPUTS as readonly string[]).includes(o))
        throw invalidAgent(`agent ${a.id}: unknown output ${o}`)
    }
    if (a.budget_limit_minor_per_day !== 0) {
      // EUR 0 (D-014): no agent commits money by itself.
      throw invalidAgent(`agent ${a.id}: budget limit must be 0`)
    }
    for (const req of AGENT_AUDIT) {
      if (!a.audit.includes(req))
        throw invalidAgent(`agent ${a.id}: audit must include ${req}`)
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
  definitions.map((d) => ({
    ...d,
    allowed_actions: [...d.allowed_actions],
    reads: [...d.reads],
    outputs: [...d.outputs],
    audit: [...d.audit],
  }))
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
  return AGENTS.map((a) => ({
    ...a,
    allowed_actions: [...a.allowed_actions],
    reads: [...a.reads],
    outputs: [...a.outputs],
    audit: [...a.audit],
  }))
}
