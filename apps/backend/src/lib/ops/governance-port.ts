/**
 * Governance port (commerce-operations.md section 6.1, frozen v1).
 * CEO-owned: workers import these types and never edit this file.
 *
 * Every external or financial step calls `authorize` immediately before it
 * acts, acts only on "allow", and reports the outcome with `confirm`.
 * `DenyAllGovernance` is the default binding until the governance module is
 * wired at integration, so nothing can act before governance exists.
 */
export type GovernedAction = string

export type GovernanceActor = {
  type: "admin" | "system" | "agent"
  id: string
}

export type AuthorizeRequest = {
  actor: GovernanceActor
  action: GovernedAction
  store_id: string | null
  market: string | null
  supplier_id?: string | null
  resource: { type: string; id: string }
  /** "simulation" only for simulation/mock connectors; anything else is "live". */
  effect_mode: "live" | "simulation"
  /** Required (with currency) when the catalogue marks the action financial. */
  amount_minor?: number
  currency?: string
  /** Canonicalised and hashed by governance for approval binding. */
  params: Record<string, unknown>
  risk?: "low" | "medium" | "high"
  /** ISO-8601 time the data this action relies on was observed. */
  data_observed_at?: string
  approval_id?: string
  /**
   * Unique per attempt (for example "so:<id>:attempt:<n>"). Governance reserves
   * budget and consumes the approval under this key. Only "allow" is stored: a
   * repeat after "allow" returns it unchanged (no second reservation or
   * consumption); after "deny" or "require_approval" the next call is
   * evaluated afresh.
   */
  idempotency_key: string
}

export type Authorization =
  | {
      decision: "allow"
      policy_version: string
      reservation_id?: string
      approval_id?: string
    }
  | {
      decision: "require_approval"
      policy_version: string
      reasons: string[]
      approval_request_id: string
    }
  | { decision: "deny"; policy_version: string; reasons: string[] }

export type ActionOutcome = {
  status: "succeeded" | "failed" | "uncertain"
  amount_minor?: number
}

export type PauseScope = {
  action: GovernedAction
  store_id?: string | null
  agent_id?: string | null
  supplier_id?: string | null
}

export interface GovernancePort {
  authorize(req: AuthorizeRequest): Promise<Authorization>
  confirm(
    authorizationRef: { idempotency_key: string },
    outcome: ActionOutcome
  ): Promise<void>
  isPaused(scope: PauseScope): Promise<boolean>
}

export const DENY_ALL_POLICY_VERSION = "deny-all-v1"

/** Default binding: denies every action and reports everything as paused. */
export const DenyAllGovernance: GovernancePort = {
  async authorize() {
    return {
      decision: "deny",
      policy_version: DENY_ALL_POLICY_VERSION,
      reasons: ["governance_not_configured"],
    }
  },
  async confirm() {
    // Nothing was authorised, so there is nothing to confirm.
  },
  async isPaused() {
    return true
  },
}

/**
 * Registration key of the governance module in the Medusa app container
 * (commerce-operations.md 6.1). Module services run in isolated containers,
 * so only routes, workflow steps, subscribers and jobs (app container) resolve
 * the port; they pass the resulting Authorization into module services.
 */
export const GOVERNANCE_PORT_KEY = "governance"

/**
 * Environment names read by the policy from AC_ENVIRONMENT (contract 12.8).
 * `misconfigured` is never configured directly: it stands for an unknown
 * value, or for a missing value on a host with NODE_ENV=production. The
 * policy denies every governed action there, live and simulation alike.
 */
export type AcEnvironment =
  "development" | "test" | "staging" | "production" | "misconfigured"

export function acEnvironment(
  env: Record<string, string | undefined> = process.env
): AcEnvironment {
  const value = env.AC_ENVIRONMENT
  if (value === undefined || value === "") {
    // A production host that forgot the variable must not fall back to
    // development (simulation connectors, simulation budgets).
    return env.NODE_ENV === "production" ? "misconfigured" : "development"
  }
  if (
    value === "development" ||
    value === "test" ||
    value === "staging" ||
    value === "production"
  ) {
    return value
  }
  // Unknown values ("prod", "Staging", "production ") fail closed for both
  // live and simulation effects instead of becoming production (SEC-0915-02).
  return "misconfigured"
}

type Resolver = { resolve: (key: string) => unknown }

function isGovernancePort(value: unknown): value is GovernancePort {
  const v = value as Partial<GovernancePort> | null
  return (
    !!v &&
    typeof v.authorize === "function" &&
    typeof v.confirm === "function" &&
    typeof v.isPaused === "function"
  )
}

/** Resolve the bound port from the app container, or DenyAllGovernance when none is registered. */
export function resolveGovernance(container: Resolver): GovernancePort {
  try {
    const candidate = container.resolve(GOVERNANCE_PORT_KEY)
    return isGovernancePort(candidate) ? candidate : DenyAllGovernance
  } catch {
    return DenyAllGovernance
  }
}
