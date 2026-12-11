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
  amount_minor?: number
  currency?: string
  /** Canonicalised and hashed by governance for approval binding. */
  params: Record<string, unknown>
  risk?: "low" | "medium" | "high"
  /** ISO-8601 time the data this action relies on was observed. */
  data_observed_at?: string
  approval_id?: string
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

/** Container registration key for the bound GovernancePort (set at integration). */
export const GOVERNANCE_PORT_KEY = "acGovernancePort"
