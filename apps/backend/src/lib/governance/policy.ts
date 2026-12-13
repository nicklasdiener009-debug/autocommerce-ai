import type { AuthorizeRequest, AcEnvironment } from "../ops/governance-port"
import {
  hasOutsideEffect,
  lookupAction,
  type AutonomyLevel,
  type BudgetCategory,
  type CatalogueEntry,
} from "./catalogue"

/**
 * Pure policy evaluation (commerce-operations.md 6.2, frozen v1). No I/O, no
 * clock, no AI: the service loads pauses, autonomy settings and the approval,
 * calls `evaluate`, and then performs the writes the result asks for
 * (consume the approval, reserve budget, open an approval request).
 *
 * Order of checks, first match wins:
 *  0 malformed request → deny invalid_request
 *  1 unknown action → deny unknown_action
 *  2 matching active pause → deny paused
 *  3 agent and action not in its catalogue entry → deny agent_action_not_allowed
 *  4 governance.* by a non-admin → deny admin_only
 *  5 data older than max_data_age_s (or unknown) → deny stale_data
 *  6 environment: live external/financial needs environment production AND
 *    a decision_ref on the effective setting; simulation is denied in
 *    production and otherwise defaults to the catalogue's simulation_level
 *  6a financial without amount and currency → deny amount_required
 *  7 autonomy level: 0 disabled, 1 observe_only, 2 recommend_only,
 *    3 continue with a valid approval (else require_approval), 4/5 continue
 *    within the setting's limit (else require_approval); a live financial
 *    action whose setting has no limit always needs an approval
 *  8 budget (financial): the service reserves `budget`, against
 *    `simulation` accounts for simulated actions; failure denies there even
 *    with an approval
 *  9 the service allows and consumes the approval in the same transaction.
 *
 * "allow" from `evaluate` therefore means "continue to steps 8 and 9".
 */
export const POLICY_VERSION = "governance-policy-v1"

export const PAUSE_SCOPES = [
  "global",
  "store",
  "agent",
  "action_category",
  "supplier_orders",
  "advertising",
  "price_changes",
  "publication",
  "customer_messages",
] as const
export type PauseScopeKind = (typeof PAUSE_SCOPES)[number]

/** An active pause: the latest event of its (scope, target) has active = true. */
export type ActivePause = { scope: PauseScopeKind; target: string | null }

export type PauseQuery = {
  action: string
  store_id?: string | null
  agent_id?: string | null
  supplier_id?: string | null
}

/** Domain pause scope of an action, by prefix (6.5). */
export function domainScope(action: string): PauseScopeKind | null {
  if (action.startsWith("supplier_order.")) return "supplier_orders"
  if (action.startsWith("campaign.")) return "advertising"
  if (action.startsWith("price.")) return "price_changes"
  if (action.startsWith("publication.")) return "publication"
  if (action.startsWith("customer_message.")) return "customer_messages"
  return null
}

/**
 * The (scope, target) pairs that stop this action (6.5). `supplier_orders`
 * with a target stops that supplier only (the "supplier" pause of 6.2 step 2);
 * without a target it stops all supplier orders. The other domain scopes
 * have no target.
 */
export function pauseKeysFor(q: PauseQuery): ActivePause[] {
  const keys: ActivePause[] = [{ scope: "global", target: null }]
  if (q.store_id) keys.push({ scope: "store", target: q.store_id })
  if (q.agent_id) keys.push({ scope: "agent", target: q.agent_id })
  const entry = lookupAction(q.action)
  if (entry) keys.push({ scope: "action_category", target: entry.category })
  const domain = domainScope(q.action)
  if (domain) {
    keys.push({ scope: domain, target: null })
    if (domain === "supplier_orders" && q.supplier_id) {
      keys.push({ scope: domain, target: q.supplier_id })
    }
  }
  return keys
}

/** True when an active pause matches; an unknown action counts as paused. */
export function isPausedBy(
  pauses: readonly ActivePause[],
  q: PauseQuery
): boolean {
  if (!lookupAction(q.action)) return true
  const keys = pauseKeysFor(q)
  return pauses.some((p) =>
    keys.some(
      (k) => k.scope === p.scope && (k.target ?? null) === (p.target ?? null)
    )
  )
}

export type AutonomySettingView = {
  id: string
  action: string
  agent_id: string | null
  store_id: string | null
  market: string | null
  supplier_id: string | null
  risk: "low" | "medium" | "high" | null
  level: AutonomyLevel
  max_amount_minor: number | null
  currency: string | null
  decision_ref: string | null
  set_at: Date
}

const WEIGHT = {
  agent_id: 16,
  store_id: 8,
  supplier_id: 4,
  market: 2,
  risk: 1,
} as const

/**
 * The most specific matching setting (6.5: latest per scope already chosen by
 * the caller). A set field must equal the request's value; specificity weighs
 * agent > store > supplier > market > risk; ties go to the later `set_at`,
 * then the larger id, so the choice is deterministic.
 */
export function effectiveSetting(
  settings: readonly AutonomySettingView[],
  req: Pick<
    AuthorizeRequest,
    "action" | "actor" | "store_id" | "market" | "supplier_id" | "risk"
  >
): AutonomySettingView | null {
  const agentId = req.actor.type === "agent" ? req.actor.id : null
  const value = {
    agent_id: agentId,
    store_id: req.store_id ?? null,
    supplier_id: req.supplier_id ?? null,
    market: req.market ?? null,
    risk: req.risk ?? null,
  }
  let best: { s: AutonomySettingView; w: number } | null = null
  for (const s of settings) {
    if (s.action !== req.action) continue
    let w = 0
    let ok = true
    for (const key of Object.keys(WEIGHT) as (keyof typeof WEIGHT)[]) {
      const set = s[key]
      if (set === null || set === undefined) continue
      if (set !== value[key]) {
        ok = false
        break
      }
      w += WEIGHT[key]
    }
    if (!ok) continue
    if (
      !best ||
      w > best.w ||
      (w === best.w &&
        (s.set_at.getTime() > best.s.set_at.getTime() ||
          (s.set_at.getTime() === best.s.set_at.getTime() && s.id > best.s.id)))
    ) {
      best = { s, w }
    }
  }
  return best?.s ?? null
}

export type ApprovalView = {
  id: string
  action: string
  effect_mode: "live" | "simulation"
  store_id: string | null
  params_hash: string
  decision:
    | "pending"
    | "approved"
    | "rejected"
    | "revision_requested"
    | "cancelled"
    | "expired"
  expires_at: Date
  consumed_at: Date | null
  consumed_by_key: string | null
}

export type ApprovalCheck =
  | { ok: true; already_consumed_by_this_key: boolean }
  | { ok: false; reason: string }

/** Is this approval usable for exactly this request now (6.3)? */
export function checkApproval(
  approval: ApprovalView | null,
  req: {
    action: string
    store_id: string | null
    effect_mode: string
    idempotency_key: string
  },
  params_hash: string,
  now: Date
): ApprovalCheck {
  if (!approval) return { ok: false, reason: "approval_not_found" }
  if (approval.action !== req.action)
    return { ok: false, reason: "approval_params_mismatch" }
  if ((approval.store_id ?? null) !== (req.store_id ?? null)) {
    return { ok: false, reason: "approval_params_mismatch" }
  }
  if (approval.effect_mode !== req.effect_mode) {
    return { ok: false, reason: "approval_params_mismatch" }
  }
  if (approval.params_hash !== params_hash)
    return { ok: false, reason: "approval_params_mismatch" }
  if (approval.consumed_at || approval.consumed_by_key) {
    return approval.consumed_by_key === req.idempotency_key
      ? { ok: true, already_consumed_by_this_key: true }
      : { ok: false, reason: "approval_consumed" }
  }
  if (
    approval.decision === "expired" ||
    approval.expires_at.getTime() <= now.getTime()
  ) {
    return { ok: false, reason: "approval_expired" }
  }
  if (approval.decision !== "approved")
    return { ok: false, reason: `approval_${approval.decision}` }
  return { ok: true, already_consumed_by_this_key: false }
}

export type EvaluationInput = {
  request: AuthorizeRequest
  now: Date
  environment: AcEnvironment
  /** Active pauses (latest event per scope and target is active). */
  pauses: readonly ActivePause[]
  /** Latest autonomy setting per scope for this action. */
  settings: readonly AutonomySettingView[]
  /** Actions the acting agent's catalogue entry allows (6.2 step 3). */
  agent_actions: readonly string[]
  /** Hash of the request (paramsHash), computed by the caller. */
  params_hash: string
  /** The approval named by request.approval_id, loaded by the caller. */
  approval: ApprovalView | null
}

export type BudgetNeed = {
  category: BudgetCategory
  mode: "real" | "simulation"
  amount_minor: number
  currency: string
}

export type Evaluation =
  | {
      decision: "deny"
      reasons: string[]
      level: AutonomyLevel | null
      setting_id: string | null
    }
  | {
      decision: "require_approval"
      reasons: string[]
      level: AutonomyLevel
      setting_id: string | null
    }
  | {
      decision: "allow"
      reasons: string[]
      level: AutonomyLevel
      setting_id: string | null
      /** Set when the allow rests on an approval the service must consume. */
      approval: { id: string; already_consumed_by_this_key: boolean } | null
      /** Set for financial actions: the service reserves it (step 8). */
      budget: BudgetNeed | null
    }

const CURRENCY = /^[a-z]{3}$/
// Review SEC-0915-04: markets are lower-case codes ("nl", "de-at"); any other
// spelling would silently skip a market-scoped autonomy setting.
const MARKET = /^[a-z]{2}(-[a-z]{2})?$/
const SKEW_MS = 60_000
/**
 * Governance id alphabet (actor ids, approval ids). The service checks it in
 * `prepare` too; the policy repeats it so evaluate() fails closed on its own
 * (lead, B33 round).
 */
export const ACTOR_ID = /^[A-Za-z0-9_.:-]{1,128}$/

function malformed(r: AuthorizeRequest): boolean {
  if (!r || typeof r !== "object") return true
  const a = r.actor
  if (!a || !["admin", "system", "agent"].includes(a.type)) return true
  if (typeof a.id !== "string" || !ACTOR_ID.test(a.id)) return true
  if (r.effect_mode !== "live" && r.effect_mode !== "simulation") return true
  if (typeof r.idempotency_key !== "string" || !r.idempotency_key) return true
  if (
    !r.resource ||
    typeof r.resource.type !== "string" ||
    typeof r.resource.id !== "string"
  ) {
    return true
  }
  if (r.amount_minor !== undefined && r.amount_minor !== null) {
    if (!Number.isSafeInteger(r.amount_minor) || r.amount_minor < 0) return true
  }
  if (
    r.currency !== undefined &&
    r.currency !== null &&
    !CURRENCY.test(r.currency)
  )
    return true
  if (
    r.market !== undefined &&
    r.market !== null &&
    (typeof r.market !== "string" || !MARKET.test(r.market))
  )
    return true
  if (
    r.risk !== undefined &&
    r.risk !== null &&
    !["low", "medium", "high"].includes(r.risk)
  ) {
    return true
  }
  return false
}

function stale(entry: CatalogueEntry, r: AuthorizeRequest, now: Date): boolean {
  if (entry.max_data_age_s === undefined) return false
  if (typeof r.data_observed_at !== "string") return true
  const at = Date.parse(r.data_observed_at)
  if (Number.isNaN(at)) return true
  if (at > now.getTime() + SKEW_MS) return true
  return now.getTime() - at > entry.max_data_age_s * 1000
}

const deny = (
  reasons: string[],
  level: AutonomyLevel | null = null,
  setting_id: string | null = null
): Evaluation => ({ decision: "deny", reasons, level, setting_id })

export function evaluate(input: EvaluationInput): Evaluation {
  const r = input.request
  // 0
  if (malformed(r)) return deny(["invalid_request"])
  // 1
  const entry = lookupAction(r.action)
  if (!entry) return deny(["unknown_action"])
  // 2
  const agentId = r.actor.type === "agent" ? r.actor.id : null
  if (
    isPausedBy(input.pauses, {
      action: r.action,
      store_id: r.store_id,
      agent_id: agentId,
      supplier_id: r.supplier_id ?? null,
    })
  ) {
    return deny(["paused"])
  }
  // 3
  if (agentId !== null && !input.agent_actions.includes(r.action)) {
    return deny(["agent_action_not_allowed"])
  }
  // 4
  if (entry.admin_only && r.actor.type !== "admin") return deny(["admin_only"])
  // 5
  if (stale(entry, r, input.now)) return deny(["stale_data"])
  // 6
  if (input.environment === "misconfigured")
    return deny(["environment_misconfigured"])
  const setting = effectiveSetting(input.settings, r)
  const settingId = setting?.id ?? null
  let level: AutonomyLevel
  if (r.effect_mode === "simulation") {
    if (input.environment === "production")
      return deny(["simulation_in_production"], null, settingId)
    level = setting
      ? setting.level
      : (entry.simulation_level ?? entry.default_level)
  } else {
    if (
      hasOutsideEffect(entry) &&
      (input.environment !== "production" || !setting?.decision_ref)
    ) {
      return deny(["live_not_enabled"], null, settingId)
    }
    level = setting ? setting.level : entry.default_level
  }
  // IR-W2-140 M2: an approval-gated action never runs without an approval
  // unless the owner decided so (decision_ref on the setting).
  if (entry.approval_gated && level > 3 && !setting?.decision_ref) level = 3
  // 6a
  const hasAmount = r.amount_minor !== undefined && r.amount_minor !== null
  const hasCurrency = typeof r.currency === "string"
  if (entry.effect === "financial" && !(hasAmount && hasCurrency)) {
    return deny(["amount_required"], level, settingId)
  }
  if (hasAmount !== hasCurrency)
    return deny(["invalid_request"], level, settingId)
  // 7
  if (level === 0) return deny(["disabled"], level, settingId)
  if (level === 1) return deny(["observe_only"], level, settingId)
  if (level === 2) return deny(["recommend_only"], level, settingId)
  let needsApproval = level === 3
  const reasons: string[] = []
  if (level === 3) reasons.push("approval_required")
  if (
    level >= 4 &&
    entry.effect === "financial" &&
    r.effect_mode === "live" &&
    setting?.max_amount_minor == null
  ) {
    // Review M2: a live financial action never runs unlimited on autonomy;
    // without a limit on the setting every amount needs an approval.
    // Simulated actions are capped by their fixed simulation budget.
    needsApproval = true
    reasons.push("no_autonomy_limit")
  } else if (level >= 4 && setting && setting.max_amount_minor !== null) {
    const within =
      hasAmount &&
      setting.currency === r.currency &&
      (r.amount_minor as number) <= setting.max_amount_minor
    if (!within) {
      needsApproval = true
      reasons.push("above_autonomy_limit")
    }
  }
  let approval: { id: string; already_consumed_by_this_key: boolean } | null =
    null
  if (needsApproval) {
    if (!r.approval_id) {
      return {
        decision: "require_approval",
        reasons,
        level,
        setting_id: settingId,
      }
    }
    const check = checkApproval(input.approval, r, input.params_hash, input.now)
    if (!check.ok) return deny([check.reason], level, settingId)
    approval = {
      id: r.approval_id,
      already_consumed_by_this_key: check.already_consumed_by_this_key,
    }
  }
  // 8 (performed by the service)
  const budget: BudgetNeed | null =
    entry.effect === "financial" && entry.budget_category
      ? {
          category: entry.budget_category,
          mode: r.effect_mode === "simulation" ? "simulation" : "real",
          amount_minor: r.amount_minor as number,
          currency: r.currency as string,
        }
      : null
  return {
    decision: "allow",
    reasons: approval ? ["approved"] : ["autonomy"],
    level,
    setting_id: settingId,
    approval,
    budget,
  }
}
